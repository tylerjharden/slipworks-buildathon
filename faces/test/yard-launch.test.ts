import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:net"
import { dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import assert from "node:assert/strict"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
const scriptSource = readFileSync(join(repoRoot, "scripts", "yard.mjs"), "utf8")
const scratchRoot = "/tmp/opencode"

const SENTINEL_DIRS = ["platform/data", "fleet/data", "marketplace/data"]

type Yard = {
  root: string
  script: string
}

function makeYard(platformMain: string): Yard {
  const root = mkdtempSync(join(scratchRoot, "yard-launch-"))
  const script = join(root, "scripts", "yard.mjs")
  mkdirSync(join(root, "scripts"), { recursive: true })
  writeFileSync(script, scriptSource)
  for (const dir of SENTINEL_DIRS) {
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, dir, "sentinel.txt"), "sentinel")
  }
  mkdirSync(join(root, "platform/src"), { recursive: true })
  mkdirSync(join(root, "platform/fixtures"), { recursive: true })
  writeFileSync(join(root, "platform/src/main.ts"), platformMain)
  writeFileSync(join(root, "platform/fixtures/catalog-candidates.json"), "{}")
  return { root, script }
}

function makePriorRun(root: string): string {
  const runs = join(root, ".yard-runs")
  mkdirSync(join(runs, "yard-prior"), { recursive: true })
  writeFileSync(join(runs, "yard-prior", "prior.txt"), "prior")
  return join(runs, "yard-prior")
}

function launch(yard: Yard) {
  const child = spawn(process.execPath, [yard.script], {
    cwd: yard.root,
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", NODE_ENV: process.env.NODE_ENV ?? "development" },
    stdio: ["ignore", "ignore", "ignore"],
  })
  child.unref()
  return child
}

function assertSentinels(root: string) {
  for (const dir of SENTINEL_DIRS) {
    assert.equal(readFileSync(join(root, dir, "sentinel.txt"), "utf8"), "sentinel", `${dir} sentinel was destroyed`)
  }
}

async function waitForExit(child: ReturnType<typeof spawn>, timeout = 20_000) {
  return await new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.removeListener("exit", onExit)
      reject(new Error("the launch did not exit in time"))
    }, timeout)
    const onExit = (code: number | null, signal: string | null) => {
      clearTimeout(timer)
      resolve({ code, signal })
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      clearTimeout(timer)
      resolve({ code: child.exitCode, signal: child.signalCode })
      return
    }
    child.once("exit", onExit)
  })
}

async function poll(predicate: () => boolean, timeout = 15_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(50)
  }
  throw new Error("a condition was never met in time")
}

function runDirs(root: string): string[] {
  const runs = join(root, ".yard-runs")
  if (!existsSync(runs)) return []
  return readdirSync(runs).map((name) => join(runs, name))
}

test("a failed launch leaves the sentinels and no run directory behind", async () => {
  const yard = makeYard("process.exit(3)")
  try {
    const child = launch(yard)
    const { code } = await waitForExit(child)
    assert.notEqual(code, 0, "a failed launch must exit non-zero")
    assertSentinels(yard.root)
    if (runDirs(yard.root).length > 0) {
      assert.fail("the failed launch left a run directory behind")
    }
  } finally {
    rmSync(yard.root, { recursive: true, force: true })
  }
})

test("a taken port exits non-zero and destroys no state", async () => {
  const blocker: Server = createServer()
  let yard: Yard | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      blocker.once("error", reject)
      blocker.listen(8787, "127.0.0.1", () => resolve())
    })
    yard = makeYard("setInterval(() => {}, 1000)")
    const prior = makePriorRun(yard.root)
    const child = launch(yard)
    const { code } = await waitForExit(child)
    assert.notEqual(code, 0, "a launch with a taken port must exit non-zero")
    assertSentinels(yard.root)
    assert.equal(readFileSync(join(prior, "prior.txt"), "utf8"), "prior", "an earlier run directory was destroyed")
    assert.deepEqual(runDirs(yard.root), [prior], "the launch created a run directory despite the taken port")
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()))
    if (yard) rmSync(yard.root, { recursive: true, force: true })
  }
})

test("SIGINT removes only the directory that launch created", async () => {
  const yard = makeYard("setInterval(() => {}, 1000)")
  try {
    const prior = makePriorRun(yard.root)
    const child = launch(yard)
    let created = ""
    let exited = false
    const exitPromise = waitForExit(child)
    void exitPromise.then(
      () => {
        exited = true
      },
      () => {},
    )
    try {
      await poll(() => {
        const found = runDirs(yard.root).filter((dir) => dir !== prior)
        if (found.length > 0) {
          created = found[0] ?? ""
          return true
        }
        return false
      })
      assert.ok(created, "the launch created no run directory")
      await delay(500)
      child.kill("SIGINT")
      const { code } = await exitPromise
      assert.equal(code, 0, "SIGINT should exit zero")
      assert.equal(
        readdirSync(join(yard.root, ".yard-runs")).includes("yard-prior"),
        true,
        "the earlier run directory was destroyed",
      )
      assert.equal(readFileSync(join(prior, "prior.txt"), "utf8"), "prior")
      assertSentinels(yard.root)
      assert.deepEqual(runDirs(yard.root), [prior], "SIGINT removed more than the directory this launch created")
    } finally {
      if (!exited && child.exitCode === null) {
        child.kill("SIGKILL")
        await Promise.race([exitPromise.catch(() => {}), delay(5_000)])
      }
    }
  } finally {
    rmSync(yard.root, { recursive: true, force: true })
  }
})
