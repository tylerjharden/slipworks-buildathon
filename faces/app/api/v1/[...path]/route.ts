import { dispatch, publicBody } from "@/lib/dispatch.ts"
import { readToken } from "@/lib/session.ts"
import { getPlane } from "@/lib/singleton.ts"
import { stampRun } from "@/lib/turn.ts"

export const dynamic = "force-dynamic"

async function handle(request: Request, path: string): Promise<Response> {
  const token = await readToken()
  const idempotencyKey = request.headers.get("idempotency-key")
  let body: unknown = null
  if (request.method !== "GET" && request.method !== "HEAD") {
    const raw = await request.text()
    if (raw.length > 0) {
      try {
        body = JSON.parse(raw) as unknown
      } catch {
        body = null
      }
    }
  }
  const started = performance.now()
  const result = await dispatch(getPlane(), {
    method: request.method,
    path,
    token,
    idempotencyKey,
    body,
  })
  if (token && result.status < 300 && isRecord(result.body) && typeof result.body.id === "string") {
    const elapsed = Math.round(performance.now() - started)
    if (path === "/v1/holds") stampRun(getPlane(), token, result.body.id, "hold_placed", elapsed)
  }
  const payload = publicBody(request.method, path, result.body)
  console.log(JSON.stringify({ level: "info", request_id: result.requestId, path, status: result.status }))
  return Response.json(payload, {
    status: result.status,
    headers: { "x-request-id": result.requestId },
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

type Context = { params: Promise<{ path: string[] }> }

export async function GET(request: Request, context: Context) {
  const { path } = await context.params
  return handle(request, `/${["v1", ...path].join("/")}`)
}

export async function POST(request: Request, context: Context) {
  const { path } = await context.params
  return handle(request, `/${["v1", ...path].join("/")}`)
}
