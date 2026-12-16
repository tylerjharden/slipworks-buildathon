import { createHash } from "node:crypto"
import {
  catalogEntrySchema,
  catalogIdSchema,
  catalogSnapshotSchema,
  candidateSchema,
  gateDecisionSchema,
  notSoldEntrySchema,
  type Candidate,
  type CatalogEntry,
  type CatalogSnapshot,
  type GateDecision,
} from "@slipworks/contracts"

export type PublishResult = {
  index: number
  slug: string | null
  disposition: "sellable" | "paused" | "not_sold" | "omitted"
  gates: GateDecision[]
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

function decision(gate: GateDecision["gate"], outcome: GateDecision["outcome"], reason: string): GateDecision {
  return gateDecisionSchema.parse({ gate, outcome, reason })
}

function slugOf(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null || !("slug" in raw)) return null
  const slug = raw.slug
  return typeof slug === "string" && /^[a-z0-9-]{1,32}$/.test(slug) ? slug : null
}

function notesAreLocal(notes: string): boolean {
  const lower = notes.toLowerCase()
  return lower.includes("localhost") || lower.includes("127.0.0.1")
}

function hostIsLocal(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost")
  } catch {
    return true
  }
}

function judgeSource(candidate: Candidate): GateDecision {
  switch (candidate.source.kind) {
    case "rejected":
      return decision("source", "fail", "source_rejected")
    case "first_party":
      return decision("source", "pass", "source_first_party")
    case "public_record":
      if (notesAreLocal(candidate.source.notes) || hostIsLocal(candidate.source.url)) {
        return decision("source", "fail", "source_rejected")
      }
      return decision("source", "pass", "source_public")
    default: {
      const unreachable: never = candidate.source
      return unreachable
    }
  }
}

function stubIsReady(candidate: Candidate): boolean {
  return (
    candidate.image_ref === "stub:1.4" &&
    candidate.price_cents !== null &&
    candidate.price_cents > 0 &&
    candidate.currency === "USD" &&
    candidate.boot_seconds !== null
  )
}

function judgeSale(candidate: Candidate): { disposition: PublishResult["disposition"]; decision: GateDecision } {
  if (candidate.slug !== "stub") {
    return { disposition: "not_sold", decision: decision("sale", "fail", "sale_not_stub") }
  }
  if (!stubIsReady(candidate)) {
    return { disposition: "omitted", decision: decision("sale", "fail", "sale_incomplete") }
  }
  switch (candidate.availability) {
    case "paused":
      return { disposition: "paused", decision: decision("sale", "fail", "sale_paused") }
    case "open":
      return { disposition: "sellable", decision: decision("sale", "pass", "sale_ok") }
    default: {
      const unreachable: never = candidate.availability
      return unreachable
    }
  }
}

function catalogIdFor(slug: string): CatalogEntry["id"] {
  return catalogIdSchema.parse(`cat_${sha256(slug).slice(0, 32)}`)
}

function toEntry(candidate: Candidate, disposition: "sellable" | "paused" | "not_sold", berth: string): CatalogEntry {
  const id = catalogIdFor(candidate.slug)
  if (disposition === "not_sold") {
    return notSoldEntrySchema.parse({
      status: "not_sold",
      id,
      berth,
      slug: candidate.slug,
      label: "Coming later",
      monogram: candidate.monogram,
      players_min: null,
      players_max: null,
      boot_seconds: null,
      price_cents: null,
      currency: null,
      image_ref: null,
    })
  }
  if (candidate.boot_seconds === null || candidate.price_cents === null) {
    throw new Error("sellable stub is missing a price or a boot time")
  }
  return catalogEntrySchema.parse({
    status: disposition,
    id,
    berth,
    slug: "stub",
    label: "Stub",
    monogram: "ST",
    players_min: candidate.players_min,
    players_max: candidate.players_max,
    boot_seconds: candidate.boot_seconds,
    price_cents: candidate.price_cents,
    currency: "USD",
    image_ref: "stub:1.4",
  })
}

export function judgeCandidates(rawCandidates: readonly unknown[], publishedAt: string): { snapshot: CatalogSnapshot; results: PublishResult[] } {
  const publishedSlugs = new Set<string>()
  const entries: CatalogEntry[] = []
  const results: PublishResult[] = []

  for (let index = 0; index < rawCandidates.length; index += 1) {
    const raw = rawCandidates[index]
    const slug = slugOf(raw)
    const parsed = candidateSchema.safeParse(raw)
    if (!parsed.success) {
      results.push({
        index,
        slug,
        disposition: "omitted",
        gates: [decision("shape", "fail", "shape_invalid")],
      })
      continue
    }

    const candidate = parsed.data
    const shapePass = decision("shape", "pass", "shape_ok")
    if (publishedSlugs.has(candidate.slug)) {
      results.push({
        index,
        slug: candidate.slug,
        disposition: "omitted",
        gates: [decision("shape", "fail", "shape_duplicate")],
      })
      continue
    }

    const source = judgeSource(candidate)
    if (source.outcome === "fail") {
      results.push({
        index,
        slug: candidate.slug,
        disposition: "omitted",
        gates: [shapePass, source],
      })
      continue
    }

    const sale = judgeSale(candidate)
    if (sale.disposition === "omitted") {
      results.push({
        index,
        slug: candidate.slug,
        disposition: "omitted",
        gates: [shapePass, source, sale.decision],
      })
      continue
    }

    const berth = String(entries.length + 1).padStart(2, "0")
    entries.push(toEntry(candidate, sale.disposition, berth))
    publishedSlugs.add(candidate.slug)
    results.push({
      index,
      slug: candidate.slug,
      disposition: sale.disposition,
      gates: [shapePass, source, sale.decision],
    })
  }

  const contentHash = sha256(JSON.stringify(entries))
  const snapshot = catalogSnapshotSchema.parse({
    id: `snap_${contentHash.slice(0, 32)}`,
    published_at: publishedAt,
    content_hash: contentHash,
    entries,
  })
  return { snapshot, results }
}
