import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { memberIdSchema, sha256Schema, tenantIdSchema } from "@slipworks/contracts"
import { PortError, type SessionPort } from "./ports.ts"
import { sha256 } from "./store.ts"

const fileSchema = z
  .object({
    tokens: z.array(
      z
        .object({
          hash: sha256Schema,
          tenant_id: tenantIdSchema,
          member_id: memberIdSchema,
        })
        .passthrough(),
    ),
    members: z.array(
      z
        .object({
          id: memberIdSchema,
          tenant_id: tenantIdSchema,
        })
        .passthrough(),
    ),
  })
  .passthrough()

export function fileSessions(dataDir: string): SessionPort {
  return {
    async authenticate(token) {
      const path = join(dataDir, "state.json")
      if (!existsSync(path)) return null
      let payload: unknown
      try {
        payload = JSON.parse(readFileSync(path, "utf8")) as unknown
      } catch {
        throw new PortError("session")
      }
      const parsed = fileSchema.safeParse(payload)
      if (!parsed.success) throw new PortError("session")
      const hash = sha256(token)
      const row = parsed.data.tokens.find((item) => item.hash === hash)
      if (!row) return null
      const member = parsed.data.members.find((item) => item.id === row.member_id && item.tenant_id === row.tenant_id)
      if (!member) return null
      return { tenantId: row.tenant_id, memberId: member.id }
    },
  }
}
