import {
  catalogResponseSchema,
  errorSchema,
  healthSchema,
  idempotencyKeySchema,
  mintRequestId,
  runtimeRequestSchema,
  type ErrorCode,
  type RequestId,
} from "@slipworks/contracts"
import { PlaneError } from "./errors.ts"
import { completeRuntime, type NexusResult } from "./nexus.ts"
import type { Plane } from "./plane.ts"

export type DispatchInput = {
  method: string
  path: string
  token: string | null
  idempotencyKey: string | null
  body: unknown
  complete?: (text: string) => Promise<NexusResult>
}

export type DispatchResult = {
  status: number
  body: unknown
  requestId: RequestId
}

const ID = "([a-z]{2,4}_[0-9a-f]{32})"

function fail(status: number, code: ErrorCode, message: string, requestId: RequestId): DispatchResult {
  return {
    status,
    requestId,
    body: errorSchema.parse({ error: { code, message, request_id: requestId } }),
  }
}

function keyOf(value: string | null, required: boolean): string | null {
  if (value === null) {
    if (required) throw new PlaneError(400, "invalid", "idempotency key is required")
    return null
  }
  if (!idempotencyKeySchema.safeParse(value).success) {
    throw new PlaneError(400, "invalid", "idempotency key is invalid")
  }
  return value
}

function match(path: string, pattern: RegExp): RegExpMatchArray | null {
  return path.match(pattern)
}

export async function dispatch(plane: Plane, input: DispatchInput): Promise<DispatchResult> {
  const requestId = mintRequestId()
  const method = input.method.toUpperCase()
  const path = input.path
  try {
    if (method === "GET" && path === "/v1/health") {
      return { status: 200, requestId, body: healthSchema.parse({ ok: true }) }
    }
    if (method === "GET" && path === "/v1/catalog") {
      return {
        status: 200,
        requestId,
        body: catalogResponseSchema.parse({ snapshot: plane.catalog() }),
      }
    }
    if (method === "POST" && path === "/v1/tenants") {
      const key = keyOf(input.idempotencyKey, true)
      return { status: 201, requestId, body: plane.createTenant(input.body, requestId, key) }
    }
    const tenantRead = match(path, new RegExp(`^/v1/tenants/${ID}$`))
    if (method === "GET" && tenantRead?.[1]) {
      return { status: 200, requestId, body: plane.readTenant(input.token, tenantRead[1]) }
    }
    if (method === "POST" && path === "/v1/asks") {
      return { status: 201, requestId, body: plane.createAsk(input.token, input.body, requestId) }
    }
    if (method === "POST" && path === "/v1/quotes") {
      return { status: 201, requestId, body: plane.createQuote(input.token, input.body, requestId) }
    }
    if (method === "POST" && path === "/v1/holds") {
      const key = keyOf(input.idempotencyKey, true)
      const held = plane.createHold(input.token, input.body, requestId, key)
      return { status: held.status, requestId, body: held.body }
    }
    const release = match(path, new RegExp(`^/v1/holds/${ID}/release$`))
    if (method === "POST" && release?.[1]) {
      return { status: 200, requestId, body: plane.releaseHold(input.token, release[1], requestId) }
    }
    if (method === "POST" && path === "/v1/payments") {
      const key = keyOf(input.idempotencyKey, true)
      const paid = plane.pay(input.token, input.body, requestId, key, "capture", 30)
      return { status: paid.status, requestId, body: paid.body }
    }
    const booking = match(path, new RegExp(`^/v1/bookings/${ID}$`))
    if (method === "GET" && booking?.[1]) {
      return { status: 200, requestId, body: plane.getBooking(input.token, booking[1], requestId) }
    }
    if (method === "POST" && path === "/v1/allocations") {
      const key = keyOf(input.idempotencyKey, true)
      const reserved = plane.allocate(input.token, input.body, requestId, key)
      return { status: reserved.status, requestId, body: reserved.body }
    }
    const server = match(path, new RegExp(`^/v1/servers/${ID}$`))
    if (method === "GET" && server?.[1]) {
      return { status: 200, requestId, body: plane.getServer(input.token, server[1]) }
    }
    const stop = match(path, new RegExp(`^/v1/servers/${ID}/stop$`))
    if (method === "POST" && stop?.[1]) {
      return { status: 200, requestId, body: plane.stopServer(input.token, stop[1], requestId) }
    }
    if (method === "POST" && path === "/v1/runtime/complete") {
      const parsed = runtimeRequestSchema.safeParse(input.body)
      if (!parsed.success) throw new PlaneError(400, "invalid", "runtime body is invalid")
      plane.who(input.token)
      const key = keyOf(input.idempotencyKey, true)
      const complete = input.complete ?? ((text: string) => completeRuntime({ purpose: parsed.data.purpose, input: text }))
      const result = await complete(parsed.data.input)
      plane.noteRuntime(input.token, requestId, key)
      return {
        status: 200,
        requestId,
        body: { text: result.text, latency_ms: result.latency_ms, response_model: result.response_model },
      }
    }
    return fail(404, "not_found", "route not found", requestId)
  } catch (error) {
    if (error instanceof PlaneError) return fail(error.status, error.code, error.message, requestId)
    return fail(500, "nexus_unavailable", "the yard could not finish that", requestId)
  }
}

export function publicBody(method: string, path: string, body: unknown): unknown {
  if (method.toUpperCase() === "POST" && path === "/v1/tenants" && isRecord(body)) {
    const rest = { ...body }
    delete rest.token
    return rest
  }
  return body
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
