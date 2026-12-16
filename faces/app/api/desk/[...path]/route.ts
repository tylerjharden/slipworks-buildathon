import { mintRequestId } from "@slipworks/contracts"
import { errorSchema } from "@slipworks/contracts"
import { PlaneError } from "@/lib/errors.ts"
import { readToken } from "@/lib/session.ts"
import { getPlane } from "@/lib/singleton.ts"
import { getRun, runsFor, stampRun } from "@/lib/turn.ts"

export const dynamic = "force-dynamic"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function fail(status: number, code: "invalid" | "unauthorized" | "not_found" | "conflict" | "payment_declined" | "hold_expired", message: string, requestId: ReturnType<typeof mintRequestId>) {
  return Response.json(errorSchema.parse({ error: { code, message, request_id: requestId } }), {
    status,
    headers: { "x-request-id": requestId },
  })
}

async function readJson(request: Request): Promise<unknown> {
  const raw = await request.text()
  if (!raw) return {}
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

export async function GET(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return handle(request, context)
}

export async function POST(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return handle(request, context)
}

async function handle(request: Request, context: { params: Promise<{ path: string[] }> }) {
  const requestId = mintRequestId()
  const token = await readToken()
  const { path } = await context.params
  const route = path.join("/")
  if (!token) return fail(401, "unauthorized", "bearer token is required", requestId)
  const plane = getPlane()
  try {
    if (request.method === "GET" && route === "servers") {
      const servers = plane.listServers(token).map((view) => ({
        id: view.server.id,
        phase: view.server.phase,
        title: view.title,
        code: view.code,
        players_online: view.server.players_online,
        players_max: view.server.players_max,
        ends_at: view.server.ends_at,
      }))
      return Response.json({ servers })
    }
    if (request.method === "GET" && path[0] === "servers" && path[1] && path.length === 2) {
      return Response.json(plane.serverView(token, path[1]))
    }
    if (request.method === "POST" && path[0] === "servers" && path[1] && path[2] === "extend") {
      return Response.json(plane.extendServer(token, path[1], requestId))
    }
    if (request.method === "POST" && path[0] === "servers" && path[1] && path[2] === "retry") {
      return Response.json(plane.retryServer(token, path[1], requestId))
    }
    if (request.method === "POST" && path[0] === "servers" && path[1] && path[2] === "stop") {
      return Response.json(plane.stopServer(token, path[1], requestId))
    }
    if (request.method === "GET" && path[0] === "bookings" && path[1] && path.length === 2) {
      const booking = plane.getBooking(token, path[1], requestId)
      const meta = plane.meta(token, path[1])
      return Response.json({ booking, meta: { ...meta, email: meta.email } })
    }
    if (request.method === "POST" && route === "checkout") {
      const body = await readJson(request)
      if (!isRecord(body) || typeof body.hold_id !== "string" || typeof body.idempotency_key !== "string") {
        return fail(400, "invalid", "payment body is invalid", requestId)
      }
      if (typeof body.email === "string") {
        const held = plane.bookingForHold(token, body.hold_id)
        plane.setReceipt(token, held.id, body.email)
      }
      const idle = body.idle_minutes === 180 ? 180 : 30
      const outcome = body.outcome === "decline" ? "decline" : "capture"
      const started = performance.now()
      const paid = plane.pay(token, { hold_id: body.hold_id }, requestId, body.idempotency_key, outcome, idle)
      if (isRecord(paid.body) && typeof paid.body.id === "string") {
        stampRun(plane, token, paid.body.id, "payment_confirmed", Math.round(performance.now() - started))
      }
      return Response.json(paid.body, { status: paid.status })
    }
    if (request.method === "GET" && path[0] === "runs" && path[1]) {
      const run = getRun(plane, token, path[1])
      if (!run) return fail(404, "not_found", "run not found", requestId)
      return Response.json({
        id: run.id,
        code: run.code,
        booking_id: run.bookingId,
        plan: run.plan,
        marks: run.marks,
        tools: run.tools,
        nexus: run.nexus,
        notice: run.notice,
      })
    }
    if (request.method === "GET" && route === "audit") {
      return Response.json({ records: plane.auditFor(token) })
    }
    if (request.method === "GET" && route === "runs") {
      return Response.json({
        runs: runsFor(plane, token).map((run) => ({ id: run.id, code: run.code, booking_id: run.bookingId })),
      })
    }
    return fail(404, "not_found", "route not found", requestId)
  } catch (error) {
    if (error instanceof PlaneError) {
      const code = error.code === "catalog_not_sellable" || error.code === "nexus_unavailable" || error.code === "forbidden" ? "conflict" : error.code
      console.log(JSON.stringify({ level: "info", request_id: requestId, path: `/api/desk/${route}`, status: error.status }))
      return fail(error.status, code, error.message, requestId)
    }
    console.log(JSON.stringify({ level: "info", request_id: requestId, path: `/api/desk/${route}`, status: 500 }))
    return fail(500, "conflict", "the yard could not finish that", requestId)
  }
}
