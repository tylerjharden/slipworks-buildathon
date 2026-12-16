import { z } from "zod"
import {
  berthSchema,
  catalogIdSchema,
  instantSchema,
  positiveCentsSchema,
  sha256Schema,
  snapshotIdSchema,
  usdSchema,
} from "./primitives.ts"

export const catalogLabelSchema = z.enum(["Stub", "Coming later"])
export const availabilitySchema = z.enum(["open", "paused"])

const firstPartySourceSchema = z
  .object({
    kind: z.literal("first_party"),
    license: z.literal("slipworks-first-party"),
    notes: z.string().max(280),
  })
  .strict()

const publicRecordSourceSchema = z
  .object({
    kind: z.literal("public_record"),
    url: z.string().regex(/^https:\/\/[^\s]{1,200}$/),
    license: z.enum(["CC0-1.0", "CC-BY-4.0", "MIT", "Apache-2.0"]),
    retrieved_at: instantSchema,
    notes: z.string().max(280),
  })
  .strict()

const rejectedSourceSchema = z
  .object({
    kind: z.literal("rejected"),
    notes: z.string().max(280),
  })
  .strict()

export const sourceSchema = z.discriminatedUnion("kind", [
  firstPartySourceSchema,
  publicRecordSourceSchema,
  rejectedSourceSchema,
])

export const imageRefSchema = z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,63}$/)

export const candidateSchema = z
  .object({
    slug: z.string().regex(/^[a-z0-9-]{1,32}$/),
    label: catalogLabelSchema,
    monogram: z.string().regex(/^[A-Z]{2}$/),
    players_min: z.number().int().min(1).max(64),
    players_max: z.number().int().min(1).max(64),
    boot_seconds: z.number().int().min(1).max(600).nullable(),
    price_cents: z.number().int().min(0).max(100_000).nullable(),
    currency: usdSchema.nullable(),
    image_ref: imageRefSchema.nullable(),
    availability: availabilitySchema,
    source: sourceSchema,
  })
  .strict()
  .refine((candidate) => candidate.players_min <= candidate.players_max, {
    path: ["players_max"],
  })
  .refine((candidate) => (candidate.price_cents === null) === (candidate.currency === null), {
    path: ["currency"],
  })
  .refine((candidate) => candidate.image_ref === null || !candidate.image_ref.includes("://"), {
    path: ["image_ref"],
  })
  .refine(
    (candidate) =>
      (candidate.label === "Stub") === (candidate.slug === "stub") &&
      (candidate.label === "Stub") === (candidate.monogram === "ST"),
    { path: ["label"] },
  )

export type Candidate = z.infer<typeof candidateSchema>

const sellableFields = {
  id: catalogIdSchema,
  berth: berthSchema,
  slug: z.literal("stub"),
  label: z.literal("Stub"),
  monogram: z.literal("ST"),
  players_min: z.number().int().min(1).max(64),
  players_max: z.number().int().min(1).max(64),
  boot_seconds: z.number().int().min(1).max(600),
  price_cents: positiveCentsSchema,
  currency: usdSchema,
  image_ref: z.literal("stub:1.4"),
}

export const sellableEntrySchema = z
  .object({ status: z.literal("sellable"), ...sellableFields })
  .strict()

export const pausedEntrySchema = z
  .object({ status: z.literal("paused"), ...sellableFields })
  .strict()

export const notSoldEntrySchema = z
  .object({
    status: z.literal("not_sold"),
    id: catalogIdSchema,
    berth: berthSchema,
    slug: z.string().regex(/^[a-z0-9-]{1,32}$/),
    label: z.literal("Coming later"),
    monogram: z.string().regex(/^[A-Z]{2}$/),
    players_min: z.null(),
    players_max: z.null(),
    boot_seconds: z.null(),
    price_cents: z.null(),
    currency: z.null(),
    image_ref: z.null(),
  })
  .strict()
  .refine((entry) => entry.slug !== "stub" && entry.monogram !== "ST")

export const catalogEntrySchema = z.discriminatedUnion("status", [
  sellableEntrySchema,
  pausedEntrySchema,
  notSoldEntrySchema,
])
export type CatalogEntry = z.infer<typeof catalogEntrySchema>

export const catalogSnapshotSchema = z
  .object({
    id: snapshotIdSchema,
    published_at: instantSchema,
    content_hash: sha256Schema,
    entries: z.array(catalogEntrySchema).max(50),
  })
  .strict()
  .refine((snapshot) => snapshot.id === `snap_${snapshot.content_hash.slice(0, 32)}`)

export type CatalogSnapshot = z.infer<typeof catalogSnapshotSchema>

export const catalogResponseSchema = z
  .object({
    snapshot: catalogSnapshotSchema.nullable(),
  })
  .strict()

export const gateNameSchema = z.enum(["source", "shape", "sale"])
export const gateDecisionSchema = z
  .object({
    gate: gateNameSchema,
    outcome: z.enum(["pass", "fail"]),
    reason: z.string().regex(/^[a-z0-9_]+$/),
  })
  .strict()
export type GateDecision = z.infer<typeof gateDecisionSchema>

export const dispositionSchema = z.enum(["sellable", "paused", "not_sold", "omitted"])

export const publishRequestSchema = z
  .object({
    candidates: z.array(z.unknown()).max(50),
  })
  .strict()

export const publishResultSchema = z
  .object({
    index: z.number().int().nonnegative(),
    slug: z.string().nullable(),
    disposition: dispositionSchema,
    gates: z.array(gateDecisionSchema).min(1).max(3),
  })
  .strict()

export const publishResponseSchema = z
  .object({
    snapshot: catalogSnapshotSchema,
    results: z.array(publishResultSchema),
    idempotent: z.boolean(),
  })
  .strict()
