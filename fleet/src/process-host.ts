import { spawn, type ChildProcess } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { joinAddressSchema } from "@slipworks/contracts"
import { hostSlotSchema, type GameHost, type WorldFile } from "./host.ts"
import { containerName, PortLedger } from "./ports.ts"

const SCRIPT = fileURLToPath(new URL("../image/stub-server.mjs", import.meta.url))

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

export function createProcessHost(): GameHost {
  const ports = new PortLedger()
  const children = new Map<string, ChildProcess>()

  function stop(name: string): void {
    const child = children.get(name)
    if (!child) return
    children.delete(name)
    if (child.exitCode === null && !child.killed) child.kill("SIGTERM")
  }

  return {
    restore(slots) {
      for (const slot of slots) ports.hold(slot.fleet, slot.pool, slot.port)
    },

    async allocate(input) {
      const port = ports.claim(input.fleet, input.pool)
      const slot = hostSlotSchema.parse({
        server_id: input.server_id,
        fleet: input.fleet,
        pool: input.pool,
        name: containerName(input.fleet, input.pool, port),
        port,
        world_dir: input.world_dir,
      })
      mkdirSync(slot.world_dir, { recursive: true })
      return slot
    },

    async release(slot) {
      stop(slot.name)
      ports.free(slot.fleet, slot.pool, slot.port)
      rmSync(slot.world_dir, { recursive: true, force: true })
    },

    async ingress(slot) {
      return joinAddressSchema.parse(`127.0.0.1:${slot.port}`)
    },

    async pullImage() {
      return undefined
    },

    async writeWorld(slot, world: WorldFile) {
      mkdirSync(slot.world_dir, { recursive: true })
      writeFileSync(join(slot.world_dir, "health"), "ok\n")
      writeFileSync(join(slot.world_dir, "world.json"), `${JSON.stringify(world)}\n`)
    },

    async start(slot) {
      stop(slot.name)
      const child = spawn(process.execPath, [SCRIPT, String(slot.port), slot.world_dir], {
        stdio: "ignore",
      })
      children.set(slot.name, child)
      child.once("exit", () => {
        if (children.get(slot.name) === child) children.delete(slot.name)
      })
    },

    async health(slot) {
      const deadline = Date.now() + 15_000
      let last = "not ready"
      while (Date.now() < deadline) {
        try {
          const response = await fetch(`http://127.0.0.1:${slot.port}/health`)
          const text = await response.text()
          if (response.status === 200 && text.trim() === "ok") return
          last = `status ${response.status}`
        } catch (error) {
          last = error instanceof Error ? error.name : "error"
        }
        await delay(100)
      }
      throw new Error(`health check failed: ${last}`.slice(0, 240))
    },

    async reap() {
      for (const name of [...children.keys()]) stop(name)
    },
  }
}
