import { createHash } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import {
  auditListSchema,
  catalogResponseSchema,
  createTenantRequestSchema,
  errorSchema,
  healthSchema,
  idempotencyKeySchema,
  mintAuditId,
  mintMemberId,
  mintRequestId,
  mintTenantId,
  mintToken,
  publishRequestSchema,
  runtimeRequestSchema,
  tenantIdSchema,
  tenantViewSchema,
  tokenSchema,
  type AuditRecord,
  type ErrorCode,
  type RequestId,
} from "@slipworks/contracts"
import { judgeCandidates } from "./gates.ts"
import { completeChat, NexusError, redactSecret } from "./nexus.ts"
import { FileStore, findReplay, findSession, remember, type State } from "./store.ts"

const BODY_LIMIT = 1_000_000

class HttpError extends Error {
  readonly status: number
  readonly code: ErrorCode

  constructor(status: number, code: ErrorCode, message: string) {
    super(message)
    this.name = "HttpError"
    this.status = status
    this.code = code
  }
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

function now(): string {
  return new Date().toISOString()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function sendJson(res: ServerResponse, status: number, body: unknown, requestId: RequestId): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "x-request-id": requestId,
  })
  res.end(payload)
}

function errorBody(status: number, code: ErrorCode, message: string, requestId: RequestId): { status: number; body: unknown } {
  return {
    status,
    body: errorSchema.parse({
      error: { code, message, request_id: requestId },
    }),
  }
}

async function readRaw(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > BODY_LIMIT) throw new HttpError(400, "invalid", "body is too large")
    chunks.push(buf)
  }
  if (size === 0) throw new HttpError(400, "invalid", "body is required")
  return Buffer.concat(chunks).toString("utf8")
}

function readJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown
  } catch {
    throw new HttpError(400, "invalid", "body is not JSON")
  }
}

function idempotencyKey(req: IncomingMessage): string | null {
  const value = req.headers["idempotency-key"]
  if (value === undefined) return null
  if (Array.isArray(value) || !idempotencyKeySchema.safeParse(value).success) {
    throw new HttpError(400, "invalid", "idempotency key is invalid")
  }
  return value
}

function requireSession(state: State, req: IncomingMessage): { tenant: State["tenants"][number]; member: State["members"][number] } {
  const header = req.headers.authorization
  if (typeof header !== "string" || !header.startsWith("Bearer ")) {
    throw new HttpError(401, "unauthorized", "bearer token is required")
  }
  const token = header.slice("Bearer ".length)
  if (!tokenSchema.safeParse(token).success) {
    throw new HttpError(401, "unauthorized", "bearer token is required")
  }
  const session = findSession(state, sha256(token))
  if (!session) throw new HttpError(401, "unauthorized", "bearer token is required")
  return session
}

function replayBody(found: { status: number; body: unknown }, markIdempotent: boolean): { status: number; body: unknown } {
  if (!markIdempotent || !isRecord(found.body)) return { status: found.status, body: found.body }
  return { status: found.status, body: { ...found.body, idempotent: true } }
}

function takeReplay(state: State, key: string | null, scope: string, requestHash: string, markIdempotent: boolean): { status: number; body: unknown } | null {
  if (key === null) return null
  const found = findReplay(state, `${scope} ${key}`, requestHash)
  if (found === "conflict") throw new HttpError(409, "conflict", "idempotency key was used with a different body")
  if (found === null) return null
  return replayBody(found, markIdempotent)
}

function storeReplay(state: State, key: string | null, scope: string, requestHash: string, status: number, body: unknown): void {
  if (key === null) return
  remember(state, { key: `${scope} ${key}`, request_hash: requestHash, status, body })
}

function writeAudit(store: FileStore, record: Omit<AuditRecord, "id" | "at">): void {
  store.appendAudit({
    id: mintAuditId(),
    at: now(),
    ...record,
  })
}

async function publish(
  store: FileStore,
  state: State,
  req: IncomingMessage,
  raw: string,
  requestId: RequestId,
): Promise<{ status: number; body: unknown }> {
  const session = requireSession(state, req)
  if (session.tenant.kind !== "studio" || session.member.role !== "owner") {
    throw new HttpError(403, "forbidden", "only a studio owner can publish the catalog")
  }
  const key = idempotencyKey(req)
  const requestHash = sha256(raw)
  const replay = takeReplay(state, key, `publish ${session.member.id}`, requestHash, true)
  if (replay) return replay

  const parsed = publishRequestSchema.safeParse(readJson(raw))
  if (!parsed.success) throw new HttpError(400, "invalid", "publish body is invalid")

  const judged = judgeCandidates(parsed.data.candidates, now())
  const body = {
    snapshot: judged.snapshot,
    results: judged.results,
    idempotent: false,
  }
  state.catalog = judged.snapshot
  storeReplay(state, key, `publish ${session.member.id}`, requestHash, 200, body)
  store.save(state)
  const sellable = judged.snapshot.entries.filter((entry) => entry.status === "sellable").length
  writeAudit(store, {
    tenant_id: session.tenant.id,
    actor: { kind: "member", id: session.member.id },
    action: "catalog.publish",
    subject: { type: "snapshot", id: judged.snapshot.id },
    request_id: requestId,
    summary: `published ${judged.snapshot.entries.length} rows, ${sellable} sellable`,
  })
  return { status: 200, body }
}

async function createTenant(
  store: FileStore,
  state: State,
  req: IncomingMessage,
  raw: string,
  requestId: RequestId,
): Promise<{ status: number; body: unknown }> {
  const key = idempotencyKey(req)
  const requestHash = sha256(raw)
  const replay = takeReplay(state, key, "tenant", requestHash, false)
  if (replay) return replay

  const parsed = createTenantRequestSchema.safeParse(readJson(raw))
  if (!parsed.success) throw new HttpError(400, "invalid", "tenant body is invalid")

  const tenant = {
    id: mintTenantId(),
    kind: parsed.data.kind,
    name: parsed.data.name,
    created_at: now(),
  }
  const member = {
    id: mintMemberId(),
    tenant_id: tenant.id,
    role: "owner" as const,
    label: parsed.data.owner_label,
  }
  const token = mintToken()
  state.tenants.push(tenant)
  state.members.push(member)
  state.tokens.push({ hash: sha256(token), tenant_id: tenant.id, member_id: member.id })
  const body = { tenant, member, token }
  storeReplay(state, key, "tenant", requestHash, 201, body)
  store.save(state)
  writeAudit(store, {
    tenant_id: tenant.id,
    actor: { kind: "member", id: member.id },
    action: "tenant.create",
    subject: { type: "tenant", id: tenant.id },
    request_id: requestId,
    summary: `created ${tenant.kind} tenant`,
  })
  return { status: 201, body }
}

function readTenant(state: State, req: IncomingMessage, tenantId: string): { status: number; body: unknown } {
  const session = requireSession(state, req)
  const parsedId = tenantIdSchema.safeParse(tenantId)
  if (!parsedId.success || parsedId.data !== session.tenant.id) {
    throw new HttpError(404, "not_found", "tenant not found")
  }
  const members = state.members.filter((member) => member.tenant_id === session.tenant.id)
  return { status: 200, body: tenantViewSchema.parse({ tenant: session.tenant, members }) }
}

function readAudit(state: State, store: FileStore, req: IncomingMessage, limitRaw: string | null): { status: number; body: unknown } {
  const session = requireSession(state, req)
  let limit = 100
  if (limitRaw !== null) {
    if (!/^\d+$/.test(limitRaw)) throw new HttpError(400, "invalid", "limit is invalid")
    limit = Number(limitRaw)
    if (limit < 1 || limit > 500) throw new HttpError(400, "invalid", "limit is invalid")
  }
  const mine = store.readAudit().filter((record) => record.tenant_id === session.tenant.id)
  const records = mine.slice(Math.max(0, mine.length - limit))
  return { status: 200, body: auditListSchema.parse({ records }) }
}

async function completeRuntime(
  store: FileStore,
  state: State,
  req: IncomingMessage,
  raw: string,
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch,
  requestId: RequestId,
): Promise<{ status: number; body: unknown }> {
  const session = requireSession(state, req)
  const key = idempotencyKey(req)
  const requestHash = sha256(raw)
  const replay = takeReplay(state, key, `runtime ${session.member.id}`, requestHash, false)
  if (replay) return replay

  const parsed = runtimeRequestSchema.safeParse(readJson(raw))
  if (!parsed.success) throw new HttpError(400, "invalid", "runtime body is invalid")

  const apiKey = env.FIREWORKS_NEXUS_API_KEY ?? ""
  if (apiKey.length === 0) throw new HttpError(503, "nexus_unavailable", "Fireworks Nexus is unavailable.")

  const started = performance.now()
  let completion: { text: string; responseModel: string }
  try {
    completion = await completeChat({ apiKey, text: parsed.data.input, fetchImpl })
  } catch (error) {
    if (error instanceof NexusError) throw new HttpError(503, "nexus_unavailable", "Fireworks Nexus is unavailable.")
    throw error
  }
  const latencyMs = Math.max(0, Math.round(performance.now() - started))
  const body = {
    text: completion.text,
    latency_ms: latencyMs,
    response_model: completion.responseModel,
  }
  storeReplay(state, key, `runtime ${session.member.id}`, requestHash, 200, body)
  store.save(state)
  writeAudit(store, {
    tenant_id: session.tenant.id,
    actor: { kind: "member", id: session.member.id },
    action: "runtime.complete",
    subject: { type: "runtime", id: requestId },
    request_id: requestId,
    summary: redactSecret(`completed ${parsed.data.purpose} in ${latencyMs} ms`, apiKey),
  })
  return { status: 200, body }
}

async function route(
  store: FileStore,
  req: IncomingMessage,
  res: ServerResponse,
  requestId: RequestId,
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch,
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1")
  const state = store.load()
  let result: { status: number; body: unknown }

  if (req.method === "GET" && url.pathname === "/health") {
    result = { status: 200, body: healthSchema.parse({ ok: true }) }
  } else if (req.method === "GET" && url.pathname === "/v1/catalog") {
    result = { status: 200, body: catalogResponseSchema.parse({ snapshot: state.catalog }) }
  } else if (req.method === "POST" && url.pathname === "/v1/catalog/publish") {
    result = await publish(store, state, req, await readRaw(req), requestId)
  } else if (req.method === "POST" && url.pathname === "/v1/tenants") {
    result = await createTenant(store, state, req, await readRaw(req), requestId)
  } else if (req.method === "GET" && url.pathname.startsWith("/v1/tenants/")) {
    const tenantId = decodeURIComponent(url.pathname.slice("/v1/tenants/".length))
    if (tenantId.length === 0 || tenantId.includes("/")) throw new HttpError(404, "not_found", "tenant not found")
    result = readTenant(state, req, tenantId)
  } else if (req.method === "GET" && url.pathname === "/v1/audit") {
    result = readAudit(state, store, req, url.searchParams.get("limit"))
  } else if (req.method === "POST" && url.pathname === "/v1/runtime/complete") {
    result = await completeRuntime(store, state, req, await readRaw(req), env, fetchImpl, requestId)
  } else {
    throw new HttpError(404, "not_found", "route not found")
  }

  sendJson(res, result.status, result.body, requestId)
}

export async function startControlPlane(options: {
  dataDir: string
  port: number
  env: Record<string, string | undefined>
  fetchImpl?: typeof fetch
}): Promise<{ url: string; close(): Promise<void> }> {
  const store = new FileStore(options.dataDir)
  const fetchImpl = options.fetchImpl ?? fetch
  let tail = Promise.resolve()
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn)
    tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  const server = createServer((req, res) => {
    void exclusive(async () => {
      const requestId = mintRequestId()
      try {
        await route(store, req, res, requestId, options.env, fetchImpl)
      } catch (error) {
        if (res.headersSent) return
        if (error instanceof HttpError) {
          const body = errorBody(error.status, error.code, error.message, requestId)
          sendJson(res, body.status, body.body, requestId)
          return
        }
        const name = error instanceof Error ? error.name : "Error"
        process.stderr.write(`${JSON.stringify({ level: "error", request_id: requestId, name })}\n`)
        const body = errorBody(500, "invalid", "control plane failed", requestId)
        sendJson(res, body.status, body.body, requestId)
      }
    })
  })

  await new Promise<void>((resolve) => {
    server.listen(options.port, "127.0.0.1", () => resolve())
  })
  const address = server.address()
  if (address === null || typeof address === "string") {
    throw new Error("control plane did not bind a port")
  }

  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      }),
  }
}
