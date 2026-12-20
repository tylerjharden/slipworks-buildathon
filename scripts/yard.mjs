import { spawn } from "node:child_process"
import { mkdirSync, readFileSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const stripe = process.env.STRIPE_SECRET_KEY ?? ""
const env = {
  ...process.env,
  PORT: "8787",
  SLIPWORKS_DATA_DIR: "platform/data",
  FLEET_PORT: "8788",
  FLEET_DATA_DIR: "fleet/data",
  FLEET_HOST: process.env.FLEET_HOST || "process",
  SLIPWORKS_PLATFORM_DATA_DIR: "platform/data",
  SLIPWORKS_PLATFORM_URL: "http://127.0.0.1:8787",
  SLIPWORKS_FLEET_URL: "http://127.0.0.1:8788",
  SLIPWORKS_MARKETPLACE_URL: "http://127.0.0.1:8789",
  MARKET_PORT: "8789",
  SLIPWORKS_MARKET_DATA_DIR: "marketplace/data",
  YARD_HOST_URL: "",
  YARD_HOST_TOKEN: "",
}

if (stripe.length > 0 && !stripe.startsWith("sk_test_")) {
  process.stderr.write("Ignoring STRIPE_SECRET_KEY because it is not a test key.\n")
  delete env.STRIPE_SECRET_KEY
}

const kids = []
let stopping = false

function shutdown(code = 0) {
  if (stopping) return
  stopping = true
  for (const child of kids) {
    if (child.exitCode === null && !child.killed) child.kill("SIGTERM")
  }
  setTimeout(() => process.exit(code), 400)
}

function run(args) {
  const child = spawn(args[0], args.slice(1), { cwd: root, env, stdio: "inherit" })
  kids.push(child)
  child.on("exit", (code, signal) => {
    if (stopping || signal) return
    if (code && code !== 0) shutdown(code)
  })
  return child
}

async function waitFor(url) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return
    } catch {
      // the process is still binding
    }
    await delay(200)
  }
  throw new Error(`timed out waiting for ${url}`)
}

async function publish() {
  const fixture = JSON.parse(readFileSync(join(root, "platform/fixtures/catalog-candidates.json"), "utf8"))
  const studio = await fetch("http://127.0.0.1:8787/v1/tenants", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "studio-example" },
    body: JSON.stringify({ kind: "studio", name: "Example Studio", owner_label: "Owner" }),
  })
  const created = await studio.json()
  if (!studio.ok || typeof created.token !== "string") throw new Error("studio was not created")
  const published = await fetch("http://127.0.0.1:8787/v1/catalog/publish", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${created.token}`,
      "idempotency-key": "publish-stub",
    },
    body: JSON.stringify(fixture),
  })
  if (!published.ok) throw new Error("catalog was not published")
}

process.on("SIGINT", () => shutdown(0))
process.on("SIGTERM", () => shutdown(0))

for (const dir of ["platform/data", "fleet/data", "marketplace/data"]) {
  rmSync(join(root, dir), { recursive: true, force: true })
  mkdirSync(join(root, dir), { recursive: true })
}

try {
  run([process.execPath, "platform/src/main.ts"])
  await waitFor("http://127.0.0.1:8787/health")
  await publish()
  run([process.execPath, "fleet/src/main.ts"])
  await waitFor("http://127.0.0.1:8788/health")
  run([process.execPath, "marketplace/src/main.ts"])
  await waitFor("http://127.0.0.1:8789/health")
  const next = process.env.YARD_NEXT === "start" ? "start" : "dev"
  run(["pnpm", "--filter", "@slipworks/faces", "exec", "next", next, "--port", "3000", "--hostname", "127.0.0.1"])
  await waitFor("http://127.0.0.1:3000")
  process.stderr.write("yard ready at http://127.0.0.1:3000\n")
  await new Promise(() => {})
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : "yard failed"}\n`)
  shutdown(1)
}
