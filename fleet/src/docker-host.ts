import { execFile } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { joinAddressSchema } from "@slipworks/contracts"
import { hostSlotSchema, type GameHost, type HostSlot, type WorldFile } from "./host.ts"
import { containerName, networkName, PortLedger } from "./ports.ts"

const IMAGE = "stub:1.4"

function docker(args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("docker", [...args], { timeout: 180_000, maxBuffer: 1_000_000 }, (error, stdout, stderr) => {
      if (error) {
        const detail = stderr.trim().length > 0 ? stderr.trim() : error.message
        reject(new Error(detail.replace(/\s+/g, " ").slice(0, 240)))
        return
      }
      resolve(stdout)
    })
  })
}

async function removeContainer(name: string): Promise<void> {
  try {
    await docker(["rm", "-f", name])
  } catch (error) {
    const message = error instanceof Error ? error.message : ""
    if (message.includes("No such container")) return
    throw error
  }
}

async function ensureNetwork(fleet: HostSlot["fleet"]): Promise<void> {
  const name = networkName(fleet)
  try {
    await docker(["network", "inspect", name])
  } catch {
    try {
      await docker(["network", "create", name])
    } catch (error) {
      const message = error instanceof Error ? error.message : ""
      if (!message.includes("already exists")) throw error
    }
  }
}

export function createDockerHost(imageDir: string): GameHost {
  const ports = new PortLedger()
  const started = new Set<string>()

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
      await removeContainer(slot.name)
      started.delete(slot.name)
      ports.free(slot.fleet, slot.pool, slot.port)
      rmSync(slot.world_dir, { recursive: true, force: true })
    },

    async ingress(slot) {
      const output = await docker(["port", slot.name, "8080/tcp"])
      const match = /(\d+\.\d+\.\d+\.\d+):(\d+)/.exec(output)
      const host = match?.[1]
      const published = match?.[2]
      if (!host || !published) throw new Error("ingress did not publish a port")
      const port = Number(published)
      if (port !== slot.port) throw new Error("ingress published the wrong port")
      return joinAddressSchema.parse(`${host}:${published}`)
    },

    async pullImage() {
      await docker(["build", "-t", IMAGE, imageDir])
    },

    async writeWorld(slot, world: WorldFile) {
      mkdirSync(slot.world_dir, { recursive: true })
      writeFileSync(join(slot.world_dir, "health"), "ok\n")
      writeFileSync(join(slot.world_dir, "world.json"), `${JSON.stringify(world)}\n`)
    },

    async start(slot) {
      await ensureNetwork(slot.fleet)
      await removeContainer(slot.name)
      await docker([
        "run",
        "-d",
        "--name",
        slot.name,
        "--network",
        networkName(slot.fleet),
        "--label",
        `slipworks.fleet=${slot.fleet}`,
        "--label",
        `slipworks.pool=${slot.pool}`,
        "--label",
        `slipworks.server=${slot.server_id}`,
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "-p",
        `127.0.0.1:${slot.port}:8080`,
        "-v",
        `${slot.world_dir}:/www:ro`,
        IMAGE,
      ])
      started.add(slot.name)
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
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      throw new Error(`health check failed: ${last}`.slice(0, 240))
    },

    async reap() {
      for (const name of started) await removeContainer(name)
      started.clear()
    },
  }
}
