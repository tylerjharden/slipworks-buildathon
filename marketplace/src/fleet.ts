import { createHash } from "node:crypto"
import { allocationSchema, createAllocationRequestSchema, idempotencyKeySchema, serverSchema } from "@slipworks/contracts"
import { PortError, type BootResult, type FleetPort } from "./ports.ts"

const BOOT_BUDGET_MS = 30_000
const POLL_MS = 200

export function scopedKey(prefix: string, raw: string): string {
  const joined = `${prefix}_${raw}`
  if (idempotencyKeySchema.safeParse(joined).success) return joined
  const digest = createHash("sha256").update(joined).digest("hex").slice(0, 32)
  const hashed = idempotencyKeySchema.safeParse(`${prefix}_${digest}`)
  if (!hashed.success) throw new PortError("fleet")
  return hashed.data
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

export function httpFleet(baseUrl: string, fetchImpl: typeof fetch = fetch): FleetPort {
  async function send(path: string, token: string, idempotencyKey: string | null, body: unknown): Promise<unknown> {
    let response: Response
    try {
      const headers: Record<string, string> = { authorization: `Bearer ${token}` }
      if (idempotencyKey) headers["idempotency-key"] = idempotencyKey
      if (body !== undefined) headers["content-type"] = "application/json"
      response = await fetchImpl(new URL(path, baseUrl), {
        method: body === undefined ? "GET" : "POST",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      })
    } catch {
      throw new PortError("fleet")
    }
    if (!response.ok) throw new PortError("fleet")
    try {
      return (await response.json()) as unknown
    } catch {
      throw new PortError("fleet")
    }
  }

  async function watch(serverId: string, token: string): Promise<BootResult> {
    const deadline = Date.now() + BOOT_BUDGET_MS
    while (Date.now() < deadline) {
      let server
      try {
        server = serverSchema.parse(await send(`/v1/servers/${serverId}`, token, null, undefined))
      } catch (error) {
        if (error instanceof PortError) throw error
        throw new PortError("fleet")
      }
      if (server.phase === "joinable") return { outcome: "joinable", serverId: server.id }
      if (server.phase === "failed" || server.phase === "stopped") return { outcome: "failed" }
      await delay(POLL_MS)
    }
    return { outcome: "failed" }
  }

  return {
    async reserve(input) {
      const parsed = createAllocationRequestSchema.safeParse({
        hold_id: input.holdId,
        catalog_entry_id: input.catalogEntryId,
        pool: "A",
        intent: "reserve",
      })
      if (!parsed.success) throw new PortError("fleet")
      const body = parsed.data
      let allocation
      try {
        allocation = allocationSchema.parse(await send("/v1/allocations", input.token, input.idempotencyKey, body))
      } catch (error) {
        if (error instanceof PortError) throw error
        throw new PortError("fleet")
      }
      if (allocation.state !== "reserved") throw new PortError("fleet")
      return { allocationId: allocation.id, holdId: allocation.hold_id }
    },
    async boot(input) {
      const parsed = createAllocationRequestSchema.safeParse({
        hold_id: input.holdId,
        catalog_entry_id: input.catalogEntryId,
        pool: "A",
        intent: "boot",
        payment_id: input.paymentId,
        players: input.players,
        ends_at: input.endsAt,
      })
      if (!parsed.success) throw new PortError("fleet")
      const body = parsed.data
      let allocation
      try {
        allocation = allocationSchema.parse(await send("/v1/allocations", input.token, input.idempotencyKey, body))
      } catch (error) {
        if (error instanceof PortError) throw error
        throw new PortError("fleet")
      }
      if (allocation.state !== "booting") throw new PortError("fleet")
      return watch(allocation.server_id, input.token)
    },
    async release(input) {
      let allocation
      try {
        allocation = allocationSchema.parse(
          await send(`/v1/allocations/${input.allocationId}/release`, input.token, input.idempotencyKey, {}),
        )
      } catch (error) {
        if (error instanceof PortError) throw error
        throw new PortError("fleet")
      }
      if (allocation.state !== "released") throw new PortError("fleet")
    },
  }
}
