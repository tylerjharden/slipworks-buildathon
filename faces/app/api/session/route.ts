import { openSession } from "@/lib/session.ts"
import { getPlane } from "@/lib/singleton.ts"

export const dynamic = "force-dynamic"

export async function POST() {
  const opened = await openSession()
  const view = getPlane().readTenant(opened.token, getPlane().who(opened.token).tenantId)
  return Response.json({ tenant: view.tenant, created: opened.created })
}
