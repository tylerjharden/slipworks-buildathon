import { createHash } from "node:crypto"
import {
  catalogIdSchema,
  catalogResponseSchema,
  catalogSnapshotSchema,
  type CatalogEntry,
  type CatalogSnapshot,
} from "@slipworks/contracts"

const PUBLISHED_AT = "2026-12-16T15:00:00.000Z"

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

function catalogId(slug: string): CatalogEntry["id"] {
  return catalogIdSchema.parse(`cat_${sha256(slug).slice(0, 32)}`)
}

function notSold(slug: string, monogram: string, berth: string): CatalogEntry {
  return {
    status: "not_sold",
    id: catalogId(slug),
    berth,
    slug,
    label: "Coming later",
    monogram,
    players_min: null,
    players_max: null,
    boot_seconds: null,
    price_cents: null,
    currency: null,
    image_ref: null,
  }
}

const yardEntries = [
  {
    status: "sellable",
    id: catalogId("stub"),
    berth: "01",
    slug: "stub",
    label: "Stub",
    monogram: "ST",
    players_min: 1,
    players_max: 8,
    boot_seconds: 45,
    price_cents: 240,
    currency: "USD",
    image_ref: "stub:1.4",
  },
  notSold("lane-a", "LA", "02"),
  notSold("lane-b", "LB", "03"),
  notSold("lane-c", "LC", "04"),
  notSold("lane-d", "LD", "05"),
]

export function snapshotFrom(entries: readonly unknown[], publishedAt = PUBLISHED_AT): CatalogSnapshot {
  const contentHash = sha256(JSON.stringify(entries))
  return catalogSnapshotSchema.parse({
    id: `snap_${contentHash.slice(0, 32)}`,
    published_at: publishedAt,
    content_hash: contentHash,
    entries,
  })
}

export const yardSnapshot: CatalogSnapshot = snapshotFrom(yardEntries)

export function sellableStub(snapshot: CatalogSnapshot): Extract<CatalogEntry, { status: "sellable" }> | null {
  const found = snapshot.entries.find((entry) => entry.status === "sellable" && entry.slug === "stub")
  if (!found || found.status !== "sellable") return null
  return found
}

export const REFERENCE_HOURS = 4

export function hourlyCents(sessionCents: number): number {
  return Math.max(1, Math.round(sessionCents / REFERENCE_HOURS))
}

export function quoteCents(sessionCents: number, hours: number): number {
  return Math.max(1, Math.round(hourlyCents(sessionCents) * hours))
}

export async function loadCatalog(): Promise<{ snapshot: CatalogSnapshot | null; live: boolean }> {
  const base = process.env.SLIPWORKS_PLATFORM_URL
  if (!base) return { snapshot: yardSnapshot, live: false }
  const response = await fetch(new URL("/v1/catalog", base), { cache: "no-store" })
  if (!response.ok) throw new Error("The catalog is unavailable.")
  const body = catalogResponseSchema.parse(await response.json())
  return { snapshot: body.snapshot, live: true }
}
