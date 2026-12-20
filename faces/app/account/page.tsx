import Link from "next/link"
import { readTenantId, readToken } from "@/lib/session.ts"
import { authed, platformUrl, readJson } from "@/lib/upstream.ts"

export const dynamic = "force-dynamic"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export default async function AccountPage() {
  const token = await readToken()
  const tenantId = await readTenantId()
  let name = "You"
  if (token && tenantId) {
    try {
      const response = await authed(new URL(`/v1/tenants/${tenantId}`, platformUrl()), token)
      const body: unknown = await readJson(response)
      if (response.ok && isRecord(body) && isRecord(body.tenant) && typeof body.tenant.name === "string") {
        name = body.tenant.name
      }
    } catch {
      name = "You"
    }
  }

  return (
    <div className="page narrow">
      <p className="label brass">Account</p>
      <h1 className="h2" style={{ marginTop: 8 }}>
        {name}
      </h1>
      <dl className="dl" style={{ marginTop: 20 }}>
        <dt>Face</dt>
        <dd>Yard</dd>
        <dt>Studio</dt>
        <dd>
          <Link href="/stage">Example Studio</Link>
        </dd>
        <dt>Tenant</dt>
        <dd>{tenantId || "Starting"}</dd>
      </dl>
      <p className="muted" style={{ marginTop: 16 }}>
        This browser holds the session. The token stays on the server.
      </p>
    </div>
  )
}
