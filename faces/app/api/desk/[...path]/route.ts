import { errorSchema, mintRequestId, serverSchema } from "@slipworks/contracts"
import { shortCode } from "@/lib/format.ts"
import { getLiveRun } from "@/lib/live.ts"
import { readToken } from "@/lib/session.ts"
import { authed, fleetUrl, marketplaceUrl, readJson } from "@/lib/upstream.ts"

export const dynamic = "force-dynamic"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function fail(status: number, code: "invalid" | "unauthorized" | "not_found" | "conflict", message: string) {
  const requestId = mintRequestId()
  return Response.json(errorSchema.parse({ error: { code, message, request_id: requestId } }), { status })
}

function pass(status: number, body: unknown, requestId: string | null): Response {
  const headers = new Headers({ "content-type": "application/json; charset=utf-8" })
  if (requestId) headers.set("x-request-id", requestId)
  return Response.json(body, { status, headers })
}

export async function GET(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return handle(request, context)
}

export async function POST(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return handle(request, context)
}

async function handle(request: Request, context: { params: Promise<{ path: string[] }> }) {
  const token = await readToken()
  const { path } = await context.params
  if (!token) return fail(401, "unauthorized", "bearer token is required")

  if (request.method === "GET" && path[0] === "servers" && path.length === 1) {
    const response = await authed(new URL("/v1/servers", fleetUrl()), token)
    const body: unknown = await readJson(response)
    if (!response.ok || !isRecord(body) || !Array.isArray(body.servers)) {
      return pass(response.status, body, response.headers.get("x-request-id"))
    }
    const servers = body.servers.filter(isRecord).map((row) => ({
      id: String(row.id),
      phase: String(row.phase),
      title: "Stub",
      code: shortCode(String(row.id)),
      players_online: Number(row.players_online),
      players_max: Number(row.players_max),
      ends_at: String(row.ends_at),
    }))
    return Response.json({ servers })
  }

  if (request.method === "GET" && path[0] === "servers" && path[1] && path.length === 2) {
    const response = await authed(new URL(`/v1/servers/${path[1]}`, fleetUrl()), token)
    const body: unknown = await readJson(response)
    if (!response.ok) return pass(response.status, body, response.headers.get("x-request-id"))
    const server = serverSchema.parse(body)
    const durations = server.steps.reduce((sum, step) => sum + (step.duration_ms ?? 0), 0)
    return Response.json({
      title: "Stub",
      code: shortCode(server.id),
      started_at: new Date(Date.now() - durations).toISOString(),
      ask_to_joinable_ms: server.phase === "joinable" ? durations : null,
      logs: server.steps
        .filter((step) => step.state === "done" || step.state === "failed")
        .map((step) => ({ stamp: new Date().toISOString(), line: `${step.name} ${step.state}` })),
      server,
    })
  }

  if (request.method === "POST" && path[0] === "servers" && path[1] && path[2] === "stop") {
    const response = await authed(new URL(`/v1/servers/${path[1]}/stop`, fleetUrl()), token, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    })
    const body: unknown = await readJson(response)
    if (!response.ok) return pass(response.status, body, response.headers.get("x-request-id"))
    const server = serverSchema.parse(body)
    return Response.json({
      title: "Stub",
      code: shortCode(server.id),
      started_at: new Date().toISOString(),
      ask_to_joinable_ms: null,
      logs: [],
      server,
    })
  }

  if (request.method === "GET" && path[0] === "bookings" && path[1] && path.length === 2) {
    const response = await authed(new URL(`/v1/bookings/${path[1]}`, marketplaceUrl()), token)
    const body: unknown = await readJson(response)
    if (!response.ok) return pass(response.status, body, response.headers.get("x-request-id"))
    return Response.json({
      booking: body,
      meta: { title: "Stub", code: shortCode(path[1]), email: "you@example.com" },
    })
  }

  if (request.method === "POST" && path.join("/") === "checkout") {
    const payload: unknown = await request.json().catch(() => null)
    if (!isRecord(payload) || typeof payload.hold_id !== "string" || typeof payload.idempotency_key !== "string") {
      return fail(400, "invalid", "payment body is invalid")
    }
    const mode = payload.mode === "stripe" ? "stripe" : "trial"
    const target = mode === "stripe" ? "/v1/payments" : "/v1/trials"
    const response = await authed(new URL(target, marketplaceUrl()), token, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": payload.idempotency_key },
      body: JSON.stringify({ hold_id: payload.hold_id }),
    })
    const body: unknown = await readJson(response)
    return pass(response.status, body, response.headers.get("x-request-id"))
  }

  if (request.method === "GET" && path[0] === "runs" && path[1]) {
    const run = getLiveRun(path[1])
    if (!run) return fail(404, "not_found", "run not found")
    return Response.json(run)
  }

  return fail(404, "not_found", "route not found")
}
