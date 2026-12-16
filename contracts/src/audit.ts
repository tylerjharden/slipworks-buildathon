import { z } from "zod"
import { auditIdSchema, instantSchema, memberIdSchema, requestIdSchema, tenantIdSchema } from "./primitives.ts"

export const auditActionSchema = z.enum(["tenant.create", "catalog.publish", "runtime.complete"])
export type AuditAction = z.infer<typeof auditActionSchema>

export const auditActorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("member"), id: memberIdSchema }).strict(),
  z.object({ kind: z.literal("system"), id: z.literal("control-plane") }).strict(),
])

export const auditRecordSchema = z
  .object({
    id: auditIdSchema,
    at: instantSchema,
    tenant_id: tenantIdSchema.nullable(),
    actor: auditActorSchema,
    action: auditActionSchema,
    subject: z
      .object({
        type: z.enum(["tenant", "snapshot", "runtime"]),
        id: z.string().min(1).max(80),
      })
      .strict(),
    request_id: requestIdSchema,
    summary: z.string().min(1).max(240),
  })
  .strict()
export type AuditRecord = z.infer<typeof auditRecordSchema>

export const auditListSchema = z
  .object({
    records: z.array(auditRecordSchema).max(500),
  })
  .strict()
