import { z } from "zod"
import { instantSchema, memberIdSchema, tenantIdSchema, tokenSchema } from "./primitives.ts"

export const tenantKindSchema = z.enum(["player", "studio"])
export type TenantKind = z.infer<typeof tenantKindSchema>

export const faceSchema = z.enum(["yard", "stage"])
export type Face = z.infer<typeof faceSchema>

export function faceFor(kind: TenantKind): Face {
  switch (kind) {
    case "player":
      return "yard"
    case "studio":
      return "stage"
    default: {
      const unreachable: never = kind
      return unreachable
    }
  }
}

export const tenantSchema = z
  .object({
    id: tenantIdSchema,
    kind: tenantKindSchema,
    name: z.string().min(1).max(80),
    created_at: instantSchema,
  })
  .strict()
export type Tenant = z.infer<typeof tenantSchema>

export const memberRoleSchema = z.enum(["owner", "operator"])

export const memberSchema = z
  .object({
    id: memberIdSchema,
    tenant_id: tenantIdSchema,
    role: memberRoleSchema,
    label: z.string().min(1).max(80),
  })
  .strict()
export type Member = z.infer<typeof memberSchema>

export const createTenantRequestSchema = z
  .object({
    kind: tenantKindSchema,
    name: z.string().min(1).max(80),
    owner_label: z.string().min(1).max(80),
  })
  .strict()

export const createTenantResponseSchema = z
  .object({
    tenant: tenantSchema,
    member: memberSchema,
    token: tokenSchema,
  })
  .strict()

export const tenantViewSchema = z
  .object({
    tenant: tenantSchema,
    members: z.array(memberSchema),
  })
  .strict()
