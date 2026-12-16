import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { berthSchema, catalogIdSchema, tenantKindSchema, type CatalogId } from "@slipworks/contracts"

export type SoldStub = {
  id: CatalogId
  berth: string
  playersMax: number
}

export function stubCatalogId(): CatalogId {
  const hash = createHash("sha256").update("stub").digest("hex").slice(0, 32)
  return catalogIdSchema.parse(`cat_${hash}`)
}

export function defaultSoldStub(): SoldStub {
  return { id: stubCatalogId(), berth: "01", playersMax: 8 }
}

const platformCatalogSchema = z
  .object({
    catalog: z
      .object({
        entries: z.array(
          z
            .object({
              status: z.string(),
              id: catalogIdSchema,
              berth: berthSchema,
              slug: z.string(),
              players_max: z.number().int().min(1).max(64).nullable(),
              image_ref: z.string().nullable(),
            })
            .passthrough(),
        ),
      })
      .passthrough()
      .nullable(),
  })
  .passthrough()

export function readSoldStub(platformDataDir: string | undefined): SoldStub | null {
  const fallback = defaultSoldStub()
  if (!platformDataDir) return fallback
  const path = join(platformDataDir, "state.json")
  if (!existsSync(path)) return fallback
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"))
  } catch {
    return null
  }
  const result = platformCatalogSchema.safeParse(parsed)
  if (!result.success || result.data.catalog === null) return fallback
  const stub = result.data.catalog.entries.find(
    (entry) => entry.status === "sellable" && entry.slug === "stub" && entry.image_ref === "stub:1.4",
  )
  if (!stub || stub.players_max === null) return null
  return { id: stub.id, berth: stub.berth, playersMax: stub.players_max }
}

export const platformSessionSchema = z
  .object({
    tenants: z.array(
      z
        .object({
          id: z.string(),
          kind: tenantKindSchema,
        })
        .passthrough(),
    ),
    tokens: z.array(
      z
        .object({
          hash: z.string(),
          tenant_id: z.string(),
          member_id: z.string(),
        })
        .passthrough(),
    ),
  })
  .passthrough()
