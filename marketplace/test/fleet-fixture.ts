import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import {
  allocationSchema,
  bootStepNames,
  bootStepsSchema,
  createAllocationRequestSchema,
  mintAllocationId,
  mintServerId,
  serverSchema,
  type TenantId,
} from "@slipworks/contracts"

export type FleetMode = "joinable" | "failed" | "boot-error" | "reserve-error"

type StoredServer = {
  paymentId: string
  holdId: string
  catalogEntryId: string
  serverId: ReturnType<typeof mintServerId>
  endsAt: string
  playersMax: number
  polls: number
}

function steps(kind: "booting" | "joinable" | "failed") {
  if (kind === "joinable") {
    return bootStepsSchema.parse(bootStepNames.map((name) => ({ name, state: "done" as const, duration_ms: 10 })))
  }
  if (kind === "booting") {
    return bootStepsSchema.parse([
      { name: "reserve_berth", state: "done", duration_ms: 10 },
      { name: "pull_image", state: "active", duration_ms: null },
      { name: "write_world", state: "waiting", duration_ms: null },
      { name: "start_process", state: "waiting", duration_ms: null },
      { name: "health_check", state: "waiting", duration_ms: null },
      { name: "open_join", state: "waiting", duration_ms: null },
    ])
  }
  return bootStepsSchema.parse([
    { name: "reserve_berth", state: "done", duration_ms: 10 },
    { name: "pull_image", state: "failed", duration_ms: null },
    { name: "write_world", state: "waiting", duration_ms: null },
    { name: "start_process", state: "waiting", duration_ms: null },
    { name: "health_check", state: "waiting", duration_ms: null },
    { name: "open_join", state: "waiting", duration_ms: null },
  ])
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(payload) })
  res.end(payload)
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown
}

export async function startFleet(options: {
  tenantId: TenantId
  token: string
  mode: () => FleetMode
  trace: string[]
  password: string
  gate?: () => Promise<void>
}): Promise<{ url: string; pools: string[]; close(): Promise<void> }> {
  const pools: string[] = []
  const replay = new Map<string, unknown>()
  const servers = new Map<string, StoredServer>()
  const allocations = new Map<string, { catalogEntryId: string; holdId: string; intent: "reserve" | "boot" }>()

  function serverBody(stored: StoredServer, phase: "booting" | "joinable" | "failed") {
    const core = {
      id: stored.serverId,
      tenant_id: options.tenantId,
      hold_id: stored.holdId,
      payment_id: stored.paymentId,
      catalog_entry_id: stored.catalogEntryId,
      pool: "A" as const,
      berth: "01",
      players_online: 0,
      players_max: stored.playersMax,
      idle_stop_minutes: 30,
      ends_at: stored.endsAt,
      steps: steps(phase),
    }
    if (phase === "joinable") {
      return serverSchema.parse({
        ...core,
        phase,
        join_address: "join.example:30000",
        password: options.password,
        invite_path: "/j/testJoin1",
        failure: null,
      })
    }
    if (phase === "failed") {
      return serverSchema.parse({
        ...core,
        phase,
        join_address: null,
        password: null,
        invite_path: null,
        failure: { step: "pull_image", message: "image missing" },
      })
    }
    return serverSchema.parse({
      ...core,
      phase,
      join_address: null,
      password: null,
      invite_path: null,
      failure: null,
    })
  }

  const server = createServer((req, res) => {
    void (async () => {
      if (req.headers.authorization !== `Bearer ${options.token}`) {
        send(res, 401, { error: "unauthorized" })
        return
      }
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (req.method === "POST" && url.pathname === "/v1/allocations") {
        const key = req.headers["idempotency-key"]
        const replayKey = typeof key === "string" ? key : ""
        const cached = replay.get(replayKey)
        if (replayKey.length > 0 && cached) {
          send(res, 200, cached)
          return
        }
        const parsed = createAllocationRequestSchema.safeParse(await readJson(req))
        if (!parsed.success) {
          send(res, 400, { error: "invalid" })
          return
        }
        pools.push(parsed.data.pool)
        const mode = options.mode()
        if (parsed.data.intent === "reserve" && mode === "reserve-error") {
          send(res, 503, { error: "unavailable" })
          return
        }
        if (parsed.data.intent === "boot" && mode === "boot-error") {
          options.trace.push("boot")
          send(res, 503, { error: "unavailable" })
          return
        }
        if (parsed.data.intent === "boot" && options.gate) await options.gate()
        options.trace.push(parsed.data.intent)
        const allocationId = mintAllocationId()
        allocations.set(allocationId, {
          catalogEntryId: parsed.data.catalog_entry_id,
          holdId: parsed.data.hold_id,
          intent: parsed.data.intent,
        })
        if (parsed.data.intent === "reserve") {
          const body = allocationSchema.parse({
            id: allocationId,
            tenant_id: options.tenantId,
            catalog_entry_id: parsed.data.catalog_entry_id,
            hold_id: parsed.data.hold_id,
            pool: "A",
            intent: "reserve",
            state: "reserved",
            server_id: null,
          })
          if (replayKey.length > 0) replay.set(replayKey, body)
          send(res, 200, body)
          return
        }
        const stored: StoredServer = {
          paymentId: parsed.data.payment_id,
          holdId: parsed.data.hold_id,
          catalogEntryId: parsed.data.catalog_entry_id,
          serverId: mintServerId(),
          endsAt: parsed.data.ends_at,
          playersMax: parsed.data.players,
          polls: 0,
        }
        servers.set(stored.serverId, stored)
        const body = allocationSchema.parse({
          id: allocationId,
          tenant_id: options.tenantId,
          catalog_entry_id: parsed.data.catalog_entry_id,
          hold_id: parsed.data.hold_id,
          pool: "A",
          intent: "boot",
          state: "booting",
          server_id: stored.serverId,
        })
        if (replayKey.length > 0) replay.set(replayKey, body)
        send(res, 200, body)
        return
      }

      const releaseMatch = /^\/v1\/allocations\/([^/]+)\/release$/.exec(url.pathname)
      const allocationId = releaseMatch?.[1]
      if (req.method === "POST" && allocationId) {
        const stored = allocations.get(decodeURIComponent(allocationId))
        if (!stored) {
          send(res, 404, { error: "not found" })
          return
        }
        options.trace.push("fleet-release")
        send(res, 200, allocationSchema.parse({
          id: decodeURIComponent(allocationId),
          tenant_id: options.tenantId,
          catalog_entry_id: stored.catalogEntryId,
          hold_id: stored.holdId,
          pool: "A",
          intent: stored.intent,
          state: "released",
          server_id: null,
        }))
        return
      }

      const serverMatch = /^\/v1\/servers\/([^/]+)$/.exec(url.pathname)
      const serverId = serverMatch?.[1]
      if (req.method === "GET" && serverId) {
        const stored = servers.get(decodeURIComponent(serverId))
        if (!stored) {
          send(res, 404, { error: "not found" })
          return
        }
        const mode = options.mode()
        stored.polls += 1
        if (mode === "failed") {
          send(res, 200, serverBody(stored, "failed"))
          return
        }
        if (!options.gate && stored.polls === 1) {
          send(res, 200, serverBody(stored, "booting"))
          return
        }
        send(res, 200, serverBody(stored, "joinable"))
        return
      }

      send(res, 404, { error: "not found" })
    })().catch(() => {
      if (!res.headersSent) send(res, 500, { error: "fixture failed" })
    })
  })

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("fleet fixture did not bind")
  return {
    url: `http://127.0.0.1:${address.port}`,
    pools,
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  }
}
