import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const port = Number(process.argv[2])
const dir = process.argv[3]
if (!Number.isInteger(port) || port < 1024 || port > 65535 || typeof dir !== "string" || dir.length === 0) {
  process.exit(1)
}

const server = createServer((req, res) => {
  const path = req.url?.split("?")[0]
  if (path === "/health") {
    try {
      const body = readFileSync(join(dir, "health"))
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" })
      res.end(body)
      return
    } catch {
      res.writeHead(500)
      res.end()
      return
    }
  }
  res.writeHead(404)
  res.end()
})

server.listen(port, "127.0.0.1")
