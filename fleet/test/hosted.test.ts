import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import net from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { createIsolatedHost, factorioCommand, type HostedSlot, judgeTitle, titleIds } from "../src/hosted.ts"

test("hosted fleet behavior", async () => {
  const sockets: net.Socket[] = []
  const active = new Map<string, { id: string; dir: string }>()
  let host: ReturnType<typeof createIsolatedHost> | null = null
  const connectWithRetry = async (port: number): Promise<void> => {
    const deadline = Date.now() + 2000
    let lastError: unknown = new Error("connect timed out")
    while (Date.now() < deadline) {
      try {
        await new Promise<void>((resolveReady, rejectReady) => {
          const probe = net.connect(port, "127.0.0.1")
          sockets.push(probe)
          probe.on("connect", () => {
            probe.destroy()
            resolveReady()
          })
          probe.on("error", (error) => {
            probe.destroy()
            rejectReady(error)
          })
        })
        return
      } catch (error) {
        lastError = error
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 50))
      }
    }
    throw lastError
  }
  const scriptPath = join(tmpdir(), `hosted-listener-${process.pid}-${Date.now()}.cjs`)
  writeFileSync(scriptPath, [
    'const fs = require("node:fs")',
    'const net = require("node:net")',
    'fs.writeFileSync(require("node:path").join(process.cwd(), "env-keys.txt"), Object.keys(process.env).sort().join("\\n"))',
    'const server = net.createServer((socket) => {',
    '  let buffer = ""',
    '  socket.on("data", (chunk) => {',
    '    buffer += chunk.toString()',
    '    const index = buffer.indexOf("\\n")',
    '    if (index === -1) return',
    '    const line = buffer.slice(0, index)',
    '    if (line === "join") socket.write("joined\\n")',
    '  })',
    "})",
    'server.listen(Number(process.env.HOST_PORT), "127.0.0.1")',
    "",
  ].join("\n"))
  try {
    for (const id of titleIds) {
      const judgment = judgeTitle(id, { operatorAuthorized: false, repoRoot: tmpdir() })
      assert.equal(judgment.boot, "refused")
      assert.equal(judgment.commercial, false)
      assert.equal(judgment.gates.sku_eligible.ok, false)
      assert.equal(judgment.gates.tos_gate.ok, false)
      assert.equal(judgment.gates.hosting_path.ok, false)
    }

    const factorioJudgment = judgeTitle("factorio", { operatorAuthorized: false, repoRoot: tmpdir() })
    assert.ok(factorioJudgment.gates.tos_gate.reason?.includes("Wube"))

    const repoDir = mkdtempSync(join(tmpdir(), "hosted-repo-"))
    const outsideFile = join(tmpdir(), `hosted-binary-${process.pid}-${Date.now()}.txt`)
    writeFileSync(outsideFile, "binary")
    const outsideJudgment = judgeTitle("factorio", {
      binaryPath: outsideFile,
      operatorAuthorized: false,
      repoRoot: repoDir,
    })
    assert.equal(outsideJudgment.gates.hosting_path.ok, true)
    assert.equal(outsideJudgment.gates.tos_gate.ok, false)
    assert.equal(outsideJudgment.boot, "refused")

    const authorizedJudgment = judgeTitle("factorio", {
      binaryPath: outsideFile,
      operatorAuthorized: true,
      repoRoot: repoDir,
    })
    assert.equal(authorizedJudgment.boot, "allowed")
    assert.equal(authorizedJudgment.commercial, false)
    assert.equal(authorizedJudgment.gates.sku_eligible.ok, false)

    const insideFile = join(repoDir, "binary.txt")
    writeFileSync(insideFile, "binary")
    const insideJudgment = judgeTitle("factorio", {
      binaryPath: insideFile,
      operatorAuthorized: false,
      repoRoot: repoDir,
    })
    assert.equal(insideJudgment.gates.hosting_path.ok, false)
    rmSync(repoDir, { recursive: true, force: true })
    rmSync(outsideFile, { force: true })

    const command = factorioCommand(30200)
    assert.deepEqual(command, [
      "--start-server-load-scenario",
      "base/freeplay",
      "--bind",
      "127.0.0.1",
      "--port",
      "30200",
    ])
    assert.throws(() => factorioCommand(80))
    assert.ok(!command.includes("0.0.0.0"))

    host = createIsolatedHost(mkdtempSync(join(tmpdir(), "hosted-root-")))
    const slotOne = await host.allocate()
    const slotTwo = await host.allocate()
    active.set(slotOne.id, slotOne)
    active.set(slotTwo.id, slotTwo)
    writeFileSync(join(slotOne.dir, "marker.txt"), "one")
    writeFileSync(join(slotTwo.dir, "marker.txt"), "two")
    await host.start(slotOne.id, {
      binary: process.execPath,
      args: [scriptPath],
      bind: "127.0.0.1",
    })
    await host.start(slotTwo.id, {
      binary: process.execPath,
      args: [scriptPath],
      bind: "127.0.0.1",
    })

    const reply = async (port: number): Promise<string> => {
      await connectWithRetry(port)
      return await new Promise<string>((resolveReply, rejectReply) => {
        const socket = net.connect(port, "127.0.0.1")
        sockets.push(socket)
        let buffer = ""
        socket.on("connect", () => socket.write("join\n"))
        socket.on("data", (chunk) => {
          buffer += chunk.toString()
          if (buffer.includes("\n")) {
            socket.destroy()
            resolveReply(buffer)
          }
        })
        socket.on("error", (error) => rejectReply(error))
      })
    }

    assert.equal(await reply(slotOne.port), "joined\n")
    assert.equal(await reply(slotTwo.port), "joined\n")

    await host.stop(slotOne.id)
    await assert.rejects(new Promise<void>((resolveRefuse, rejectRefuse) => {
      const probe = net.connect(slotOne.port, "127.0.0.1")
      sockets.push(probe)
      probe.on("connect", () => {
        probe.destroy()
        resolveRefuse()
      })
      probe.on("error", (error) => rejectRefuse(error))
    }), { code: "ECONNREFUSED" })
    assert.equal(await reply(slotTwo.port), "joined\n")
    assert.ok(existsSync(join(slotOne.dir, "marker.txt")))

    const envKeys = readFileSync(join(slotTwo.dir, "env-keys.txt"), "utf8")
    assert.ok(!envKeys.includes("FIREWORKS_NEXUS_API_KEY"))
    assert.ok(!envKeys.includes("STRIPE"))

    await host.release(slotOne.id)
    active.delete(slotOne.id)
    await host.release(slotTwo.id)
    active.delete(slotTwo.id)
    assert.ok(!existsSync(slotOne.dir))
    assert.ok(!existsSync(slotTwo.dir))
    for (const port of [slotOne.port, slotTwo.port]) {
      await assert.rejects(new Promise<void>((resolveRefuse, rejectRefuse) => {
        const probe = net.connect(port, "127.0.0.1")
        sockets.push(probe)
        probe.on("connect", () => {
          probe.destroy()
          resolveRefuse()
        })
        probe.on("error", (error) => rejectRefuse(error))
      }))
    }
    const extras: HostedSlot[] = []
    for (let index = 0; index < 12; index += 1) {
      const slot: HostedSlot = await host.allocate()
      extras.push(slot)
      active.set(slot.id, slot)
      await host.start(slot.id, {
        binary: process.execPath,
        args: [scriptPath],
        bind: "127.0.0.1",
      })
      assert.equal(await reply(slot.port), "joined\n")
    }
    for (const slot of extras) {
      assert.equal(await reply(slot.port), "joined\n")
    }
    await assert.rejects(host.allocate(), /pool is full/)
    for (const slot of extras) {
      await host.release(slot.id)
      active.delete(slot.id)
    }
  } finally {
    for (const socket of sockets) socket.destroy()
    if (host) {
      for (const id of [...active.keys()]) {
        if (!active.has(id)) continue
        const result = await host.release(id).then(
          () => true,
          () => false,
        )
        if (result) active.delete(id)
      }
    }
    rmSync(scriptPath, { force: true })
  }
})
