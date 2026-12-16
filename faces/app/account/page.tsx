import Link from "next/link"
import { readToken } from "@/lib/session.ts"
import { getPlane } from "@/lib/singleton.ts"

export default async function AccountPage() {
  const token = await readToken()
  let name = "You"
  let id = ""
  if (token) {
    try {
      const who = getPlane().who(token)
      const view = getPlane().readTenant(token, who.tenantId)
      name = view.tenant.name
      id = view.tenant.id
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
        <dd>{id || "Starting"}</dd>
      </dl>
      <p className="muted" style={{ marginTop: 16 }}>
        This browser holds the session. The token stays on the server.
      </p>
    </div>
  )
}
