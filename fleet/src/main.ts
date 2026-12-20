import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { createDockerHost } from "./docker-host.ts"
import type { GameHost } from "./host.ts"
import { createProcessHost } from "./process-host.ts"
import { startFleet } from "./server.ts"
import { createYardHost } from "./yard-host.ts"

function dockerReady(): boolean {
  if (process.env.FLEET_HOST === "process") return false
  if (process.env.FLEET_HOST === "docker") return true
  const probe = spawnSync("docker", ["version"], { timeout: 3_000, stdio: "ignore" })
  return probe.status === 0
}

function readPort(value: string | undefined): number {
  const raw = value ?? "8788"
  if (!/^\d+$/.test(raw)) {
    process.stderr.write("FLEET_PORT is invalid\n")
    process.exit(1)
  }
  const port = Number(raw)
  if (port > 65535) {
    process.stderr.write("FLEET_PORT is invalid\n")
    process.exit(1)
  }
  return port
}

const dataDir = process.env.FLEET_DATA_DIR ?? fileURLToPath(new URL("../data/", import.meta.url))
const platformDataDir =
  process.env.SLIPWORKS_PLATFORM_DATA_DIR ?? fileURLToPath(new URL("../../platform/data/", import.meta.url))
const imageDir = fileURLToPath(new URL("../image/", import.meta.url))
const yardUrl = process.env.YARD_HOST_URL ?? ""
const yardToken = process.env.YARD_HOST_TOKEN ?? ""

if ((yardUrl.length > 0) !== (yardToken.length > 0)) {
  process.stderr.write("YARD_HOST_URL and YARD_HOST_TOKEN must be set together\n")
  process.exit(1)
}

const useDocker = yardUrl.length === 0 && dockerReady()
const host: GameHost =
  yardUrl.length > 0 && yardToken.length > 0
    ? createYardHost({ baseUrl: yardUrl, token: yardToken })
    : useDocker
      ? createDockerHost(imageDir)
      : createProcessHost()

const fleet = await startFleet({
  dataDir,
  port: readPort(process.env.FLEET_PORT),
  host,
  imageDir,
  platformDataDir,
})
const hostName = yardUrl.length > 0 ? "yard" : useDocker ? "docker" : "process"
process.stderr.write(`${JSON.stringify({ message: "listening", url: fleet.url, host: hostName })}\n`)
