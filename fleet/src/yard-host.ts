import { z } from "zod"
import { joinAddressSchema } from "@slipworks/contracts"
import { hostSlotSchema, type GameHost, type HostSlot, type WorldFile } from "./host.ts"
import { portInNamespace } from "./ports.ts"

const allocateResponseSchema = z
  .object({
    name: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,80}$/),
    port: z.number().int().min(1024).max(65535),
  })
  .strict()

const ingressResponseSchema = z
  .object({
    join_address: joinAddressSchema,
  })
  .strict()

const healthResponseSchema = z.object({ ok: z.literal(true) }).strict()

export type YardHostOptions = {
  baseUrl: string
  token: string
  fetchImpl?: typeof fetch
}

export function createYardHost(options: YardHostOptions): GameHost {
  const baseUrl = options.baseUrl.replace(/\/$/, "")
  if (!/^https?:\/\//.test(baseUrl)) throw new Error("yard host url is invalid")
  if (options.token.length === 0) throw new Error("yard host token is missing")
  const fetchImpl = options.fetchImpl ?? fetch
  const held = new Set<string>()

  function remember(slot: HostSlot): void {
    if (!portInNamespace(slot.fleet, slot.pool, slot.port)) {
      throw new Error("yard host returned a port outside the fleet")
    }
    const key = `${slot.fleet}:${slot.pool}:${slot.port}`
    if (held.has(key)) throw new Error("yard host returned a port the fleet already holds")
    held.add(key)
  }

  function forget(slot: HostSlot): void {
    held.delete(`${slot.fleet}:${slot.pool}:${slot.port}`)
  }

  async function post(path: string, body: unknown, allowNotFound = false): Promise<unknown> {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    })
    if (allowNotFound && response.status === 404) return null
    const text = await response.text()
    if (!response.ok) throw new Error(`yard host returned ${response.status}`)
    if (text.length === 0) return null
    return JSON.parse(text)
  }

  return {
    restore(slots) {
      for (const slot of slots) remember(slot)
    },

    async allocate(input) {
      const payload: unknown = await post("/allocate", {
        fleet: input.fleet,
        pool: input.pool,
        server_id: input.server_id,
      })
      const parsed = allocateResponseSchema.safeParse(payload)
      if (!parsed.success) throw new Error("yard host allocate response is invalid")
      const slot = hostSlotSchema.parse({
        server_id: input.server_id,
        fleet: input.fleet,
        pool: input.pool,
        name: parsed.data.name,
        port: parsed.data.port,
        world_dir: input.world_dir,
      })
      remember(slot)
      return slot
    },

    async release(slot) {
      await post("/release", { fleet: slot.fleet, pool: slot.pool, name: slot.name }, true)
      forget(slot)
    },

    async ingress(slot) {
      const payload: unknown = await post("/ingress", {
        fleet: slot.fleet,
        pool: slot.pool,
        name: slot.name,
        port: slot.port,
      })
      const parsed = ingressResponseSchema.safeParse(payload)
      if (!parsed.success) throw new Error("yard host ingress response is invalid")
      return parsed.data.join_address
    },

    async pullImage() {
      await post("/image", { image: "stub:1.4" })
    },

    async writeWorld(slot, world: WorldFile) {
      await post("/world", { name: slot.name, server_id: world.server_id, players: world.players })
    },

    async start(slot) {
      await post("/start", { name: slot.name, fleet: slot.fleet, pool: slot.pool })
    },

    async health(slot) {
      const payload: unknown = await post("/health", { name: slot.name })
      if (!healthResponseSchema.safeParse(payload).success) throw new Error("yard host health check failed")
    },

    async reap() {
      return undefined
    },
  }
}
