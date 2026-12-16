import { fileURLToPath } from "node:url"
import { startControlPlane } from "./server.ts"

function readPort(value: string | undefined): number {
  const raw = value ?? "8787"
  if (!/^\d+$/.test(raw)) {
    process.stderr.write("PORT is invalid\n")
    process.exit(1)
  }
  const port = Number(raw)
  if (port > 65535) {
    process.stderr.write("PORT is invalid\n")
    process.exit(1)
  }
  return port
}

const dataDir = process.env.SLIPWORKS_DATA_DIR ?? fileURLToPath(new URL("../data/", import.meta.url))
const plane = await startControlPlane({
  dataDir,
  port: readPort(process.env.PORT),
  env: process.env,
})
process.stderr.write(`${JSON.stringify({ message: "listening", url: plane.url })}\n`)
