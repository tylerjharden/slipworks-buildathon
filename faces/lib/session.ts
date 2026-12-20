import { randomUUID } from "node:crypto"
import { createTenantResponseSchema } from "@slipworks/contracts"
import { cookies } from "next/headers"
import { authed, platformUrl, readJson } from "./upstream.ts"

export const SESSION_COOKIE = "slipworks_session"
export const TENANT_COOKIE = "slipworks_tenant"

const cookie = {
  httpOnly: true,
  sameSite: "lax" as const,
  path: "/",
  maxAge: 60 * 60 * 24 * 30,
  secure: process.env.NODE_ENV === "production",
}

export async function readToken(): Promise<string | null> {
  const jar = await cookies()
  return jar.get(SESSION_COOKIE)?.value ?? null
}

export async function readTenantId(): Promise<string | null> {
  const jar = await cookies()
  return jar.get(TENANT_COOKIE)?.value ?? null
}

export async function openSession(): Promise<{ token: string; tenantId: string; created: boolean }> {
  const jar = await cookies()
  const current = jar.get(SESSION_COOKIE)?.value ?? null
  const tenantId = jar.get(TENANT_COOKIE)?.value ?? null
  if (current && tenantId) {
    const seen = await authed(new URL(`/v1/tenants/${tenantId}`, platformUrl()), current).catch(() => null)
    if (seen?.ok) return { token: current, tenantId, created: false }
  }
  const response = await fetch(new URL("/v1/tenants", platformUrl()), {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": `player-${randomUUID()}` },
    body: JSON.stringify({ kind: "player", name: "You", owner_label: "You" }),
    cache: "no-store",
  })
  if (!response.ok) throw new Error("The yard could not open a session.")
  const body = createTenantResponseSchema.parse(await readJson(response))
  jar.set(SESSION_COOKIE, body.token, cookie)
  jar.set(TENANT_COOKIE, body.tenant.id, cookie)
  return { token: body.token, tenantId: body.tenant.id, created: true }
}
