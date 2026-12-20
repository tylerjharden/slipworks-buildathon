import { openSession } from "@/lib/session.ts"
import { authed, platformUrl, readJson } from "@/lib/upstream.ts"

export const dynamic = "force-dynamic"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export async function POST() {
  const opened = await openSession()
  const response = await authed(new URL(`/v1/tenants/${opened.tenantId}`, platformUrl()), opened.token)
  const body: unknown = await readJson(response)
  const tenant = isRecord(body) && isRecord(body.tenant) ? body.tenant : { id: opened.tenantId, name: "You" }
  return Response.json({ tenant, created: opened.created })
}
