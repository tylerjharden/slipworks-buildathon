import { readToken } from "@/lib/session.ts"
import { marketplaceUrl } from "@/lib/upstream.ts"

export const dynamic = "force-dynamic"

const ALLOWED = ["/v1/asks", "/v1/quotes", "/v1/holds", "/v1/payments", "/v1/trials", "/v1/bookings"]

function allowed(path: string): boolean {
  return ALLOWED.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
}

async function handle(request: Request, path: string): Promise<Response> {
  const token = await readToken()
  if (!token) {
    return Response.json({ error: { code: "unauthorized", message: "bearer token is required", request_id: "missing" } }, { status: 401 })
  }
  if (!allowed(path)) {
    return Response.json({ error: { code: "not_found", message: "route not found", request_id: "missing" } }, { status: 404 })
  }
  const headers = new Headers()
  headers.set("authorization", `Bearer ${token}`)
  const idempotency = request.headers.get("idempotency-key")
  if (idempotency) headers.set("idempotency-key", idempotency)
  let body: string | undefined
  if (request.method !== "GET" && request.method !== "HEAD") {
    body = await request.text()
    if (body.length > 0) headers.set("content-type", "application/json")
  }
  const response = await fetch(new URL(path, marketplaceUrl()), {
    method: request.method,
    headers,
    body: body && body.length > 0 ? body : undefined,
    cache: "no-store",
  })
  const text = await response.text()
  const out = new Headers()
  out.set("content-type", "application/json; charset=utf-8")
  const requestId = response.headers.get("x-request-id")
  if (requestId) out.set("x-request-id", requestId)
  return new Response(text, { status: response.status, headers: out })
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
