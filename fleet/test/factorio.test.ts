import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { launchFactorio, prepareFactorio, type FactorioSession } from "../src/factorio.ts"
import { judgeTitle } from "../src/hosted.ts"

const repoRoot = mkdtempSync(join(tmpdir(), "factorio-repo-"))
const bins: string[] = []
const worlds: string[] = []
const sessions: FactorioSession[] = []

function world(name: string): string {
  const path = join(tmpdir(), `factorio-${name}-${process.pid}-${Date.now()}-${worlds.length}`)
  worlds.push(path)
  return path
}

function standIn(source: string): string {
  const path = join(tmpdir(), `factorio-stand-in-${process.pid}-${bins.length}.cjs`)
  writeFileSync(path, `#!/usr/bin/env node\n${source}\n`)
  chmodSync(path, 0o755)
  bins.push(path)
  return path
}

function udpListed(port: number): boolean {
  const needle = `0100007F:${port.toString(16).toUpperCase().padStart(4, "0")}`
  return readFileSync("/proc/net/udp", "utf8").toUpperCase().includes(needle)
}

function script(options: { bind: string | null; ready: boolean; exitNow: boolean; ignoreTerm: boolean; stdin: boolean }): string {
  const lines = [
    'const fs = require("node:fs")',
    'const dgram = require("node:dgram")',
    'fs.writeFileSync("spawned.txt", "1")',
    'fs.writeFileSync("pid.txt", String(process.pid))',
    'fs.writeFileSync("env-keys.txt", Object.keys(process.env).sort().join("\\n"))',
    'fs.appendFileSync("argv-log.jsonl", JSON.stringify(process.argv) + "\\n")',
    'const port = Number(process.argv[process.argv.indexOf("--port") + 1])',
  ]
  if (options.exitNow) lines.push("process.exit(1)")
  if (options.ignoreTerm) lines.push('process.on("SIGTERM", () => {})')
  if (options.bind !== null) {
    lines.push('const socket = dgram.createSocket("udp4")')
    lines.push(`socket.bind(port, ${JSON.stringify(options.bind)}, () => {`)
    if (options.ready) lines.push('  process.stdout.write("changing state from(CreatingGame) to(InGame)\\n")')
    lines.push("})")
  }
  if (options.stdin) {
    lines.push('let buffer = ""')
    lines.push('process.stdin.setEncoding("utf8")')
    lines.push('process.stdin.on("data", (chunk) => {')
    lines.push("  buffer += chunk")
    lines.push('  let index = buffer.indexOf("\\n")')
    lines.push("  while (index !== -1) {")
    lines.push("    const line = buffer.slice(0, index).trim()")
    lines.push("    buffer = buffer.slice(index + 1)")
    lines.push('    if (line === "/save private-base") {')
    lines.push('      fs.mkdirSync("saves", { recursive: true })')
    lines.push('      fs.writeFileSync("saves/private-base.zip", "stand-in")')
    lines.push("    }")
    lines.push('    if (line === "/quit") {')
    lines.push('      fs.appendFileSync("quit-log.txt", "quit\\n")')
    lines.push("      socket.close()")
    lines.push("      process.exit(0)")
    lines.push("    }")
    lines.push('    index = buffer.indexOf("\\n")')
    lines.push("  }")
    lines.push("})")
  }
  return lines.join("\n")
}

function input(binaryPath: string, port: number, root: string, operatorAuthorized: boolean) {
  return { binaryPath, operatorAuthorized, repoRoot, port, root }
}

test("stand-in refuses an unauthorized factorio launch before spawn", () => {
  const binary = standIn(script({ bind: "127.0.0.1", ready: true, exitNow: false, ignoreTerm: false, stdin: true }))
  const root = world("unauth")
  const fields = input(binary, 30200, root, false)
  assert.throws(() => prepareFactorio(fields), /Wube/)
  assert.throws(() => launchFactorio(fields), /Wube/)
  assert.equal(existsSync(root), false)
  assert.equal(existsSync(join(root, "spawned.txt")), false)
})

test("stand-in refuses a missing binary and an in-repo binary", () => {
  const root = world("missing")
  assert.throws(() => launchFactorio(input(join(tmpdir(), "missing-factorio-binary"), 30200, root, true)), /hosting_path_missing/)
  assert.equal(existsSync(root), false)
  const inside = join(repoRoot, "inside-binary.cjs")
  writeFileSync(inside, "#!/usr/bin/env node\n")
  chmodSync(inside, 0o755)
  const outside = world("inside-bin-world")
  assert.throws(() => launchFactorio(input(inside, 30200, outside, true)), /hosting_path_missing/)
  assert.equal(existsSync(outside), false)
})

test("stand-in refuses a world inside the repo and a port outside the range", () => {
  const binary = standIn(script({ bind: null, ready: false, exitNow: true, ignoreTerm: false, stdin: false }))
  const insideWorld = join(repoRoot, "world")
  assert.throws(() => launchFactorio(input(binary, 30200, insideWorld, true)), /world_path_inside_repo/)
  assert.equal(existsSync(insideWorld), false)
  const root = world("bad-port")
  assert.throws(() => prepareFactorio(input(binary, 80, root, true)), /port is outside the hosted range/)
  assert.throws(() => prepareFactorio(input(binary, 30212, root, true)), /port is outside the hosted range/)
  assert.equal(existsSync(root), false)
})

test("stand-in prepare writes a hidden loopback plan and does not spawn", () => {
  const binary = standIn(script({ bind: null, ready: false, exitNow: false, ignoreTerm: false, stdin: false }))
  const root = world("prepare")
  const plan = prepareFactorio(input(binary, 30200, root, true))
  const settings = JSON.parse(readFileSync(plan.settingsPath, "utf8")) as {
    visibility: { public: boolean; lan: boolean }
    username: string
    password: string
    token: string
  }
  assert.equal(settings.visibility.public, false)
  assert.equal(settings.visibility.lan, false)
  assert.equal(settings.username, "")
  assert.equal(settings.password, "")
  assert.equal(settings.token, "")
  const ini = readFileSync(plan.configPath, "utf8")
  assert.ok(ini.includes(`write-data=${root}`))
  assert.ok(ini.includes("read-data=__PATH__executable__/../../data"))
  assert.equal(existsSync(join(root, "spawned.txt")), false)
  assert.ok(plan.args.includes(`127.0.0.1:30200`))
  assert.ok(plan.args.includes("--start-server-load-scenario"))
  assert.ok(plan.args.includes("base/freeplay"))
  assert.equal(plan.args.includes("0.0.0.0"), false)
  const judgment = judgeTitle("factorio", { binaryPath: binary, operatorAuthorized: true, repoRoot })
  assert.equal(judgment.commercial, false)
  assert.equal(judgment.gates.sku_eligible.ok, false)
})

test("stand-in that exits is not ready", async () => {
  const binary = standIn(script({ bind: null, ready: false, exitNow: true, ignoreTerm: false, stdin: false }))
  const session = launchFactorio(input(binary, 30201, world("exit"), true))
  sessions.push(session)
  await assert.rejects(session.ready(1000), /factorio exited before ready/)
  assert.equal(session.phase, "failed")
})

test("stand-in without the in-game log is not ready", async () => {
  const binary = standIn(script({ bind: "127.0.0.1", ready: false, exitNow: false, ignoreTerm: false, stdin: true }))
  const session = launchFactorio(input(binary, 30202, world("silent"), true))
  sessions.push(session)
  await assert.rejects(session.ready(500), /factorio was not ready/)
  assert.equal(session.phase, "failed")
  const deadline = Date.now() + 1000
  while (udpListed(30202) && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50))
  assert.equal(udpListed(30202), false)
})

async function waitGone(pid: number): Promise<void> {
  const deadline = Date.now() + 1500
  for (;;) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    if (Date.now() >= deadline) throw new Error("stand-in pid still running")
    await new Promise((done) => setTimeout(done, 50))
  }
}

test("stand-in bound to every interface is not ready", async () => {
  const binary = standIn(script({ bind: "0.0.0.0", ready: true, exitNow: false, ignoreTerm: false, stdin: true }))
  const root = world("public-bind")
  const session = launchFactorio(input(binary, 30203, root, true))
  sessions.push(session)
  await assert.rejects(session.ready(1000), /factorio was not ready/)
  assert.equal(session.phase, "failed")
  await waitGone(Number(readFileSync(join(root, "pid.txt"), "utf8")))
})

test("stand-in save before ready is rejected", async () => {
  const binary = standIn(script({ bind: "127.0.0.1", ready: true, exitNow: false, ignoreTerm: false, stdin: true }))
  const session = launchFactorio(input(binary, 30204, world("early-save"), true))
  sessions.push(session)
  await assert.rejects(session.save(), /factorio is not ready/)
  await session.stop()
})

test("stand-in reaches ready, saves, restarts, and quits", async () => {
  const binary = standIn(script({ bind: "127.0.0.1", ready: true, exitNow: false, ignoreTerm: false, stdin: true }))
  const root = world("happy")
  const session = launchFactorio(input(binary, 30205, root, true))
  sessions.push(session)
  await session.ready(2000)
  assert.equal(session.phase, "ready")
  assert.equal(udpListed(30205), true)
  const envKeys = readFileSync(join(root, "env-keys.txt"), "utf8")
  assert.equal(envKeys.includes("FIREWORKS_NEXUS_API_KEY"), false)
  assert.equal(envKeys.includes("STRIPE"), false)
  await session.save()
  assert.equal(readFileSync(session.savePath, "utf8"), "stand-in")
  await session.restart()
  assert.equal(session.phase, "starting")
  await session.ready(2000)
  const argvLog = readFileSync(join(root, "argv-log.jsonl"), "utf8").trim().split("\n")
  const secondLine = argvLog[1]
  if (secondLine === undefined) throw new Error("missing restart argv")
  const second = JSON.parse(secondLine) as string[]
  assert.ok(second.includes("--start-server"))
  assert.ok(second.some((arg) => arg.endsWith("private-base.zip")))
  assert.equal(second.includes("--start-server-load-scenario"), false)
  await session.stop()
  assert.equal(session.phase, "stopped")
  assert.equal(readFileSync(join(root, "quit-log.txt"), "utf8"), "quit\nquit\n")
  const deadline = Date.now() + 1000
  while (udpListed(30205) && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50))
  assert.equal(udpListed(30205), false)
})

test("stand-in with an existing save starts that save", async () => {
  const binary = standIn(script({ bind: "127.0.0.1", ready: true, exitNow: false, ignoreTerm: false, stdin: true }))
  const root = world("existing")
  const saveDir = join(root, "saves")
  mkdirSync(saveDir, { recursive: true })
  writeFileSync(join(saveDir, "private-base.zip"), "stand-in")
  const session = launchFactorio(input(binary, 30206, root, true))
  sessions.push(session)
  await session.ready(2000)
  const firstLine = readFileSync(join(root, "argv-log.jsonl"), "utf8").trim().split("\n")[0]
  if (firstLine === undefined) throw new Error("missing launch argv")
  const first = JSON.parse(firstLine) as string[]
  assert.ok(first.includes("--start-server"))
  assert.equal(first.includes("--start-server-load-scenario"), false)
  await session.stop()
})

test("stand-in that ignores quit and SIGTERM is killed", async () => {
  const binary = standIn(script({ bind: "127.0.0.1", ready: true, exitNow: false, ignoreTerm: true, stdin: false }))
  const root = world("stubborn")
  const session = launchFactorio(input(binary, 30207, root, true))
  sessions.push(session)
  await session.ready(2000)
  await session.stop()
  assert.equal(session.phase, "stopped")
  await waitGone(Number(readFileSync(join(root, "pid.txt"), "utf8")))
})

test.after(async () => {
  for (const session of sessions) {
    if (session.phase !== "stopped") await session.stop()
  }
  for (const path of [...bins, ...worlds]) rmSync(path, { recursive: true, force: true })
  rmSync(repoRoot, { recursive: true, force: true })
})
