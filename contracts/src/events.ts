import { z } from "zod"
import { askSchema, holdSchema, paymentSchema, quoteSchema } from "./booking.ts"
import { bootStepNameSchema } from "./fleet.ts"
import {
  allocationIdSchema,
  correlationIdSchema,
  eventIdSchema,
  holdIdSchema,
  instantSchema,
  joinAddressSchema,
  runIdSchema,
  serverIdSchema,
  snapshotIdSchema,
  tenantIdSchema,
} from "./primitives.ts"
import { runtimePurposeSchema } from "./runtime.ts"

function envelope<
  const Type extends string,
  const Producer extends "platform" | "marketplace" | "fleet" | "faces",
  Data extends z.ZodType,
>(
  type: Type,
  producer: Producer,
  data: Data,
) {
  return z
    .object({
      id: eventIdSchema,
      type: z.literal(type),
      occurred_at: instantSchema,
      tenant_id: tenantIdSchema,
      correlation_id: correlationIdSchema,
      producer: z.literal(producer),
      data,
    })
    .strict()
}

const stepStateSchema = z.enum(["done", "active", "waiting", "failed"])

export const eventSchema = z.discriminatedUnion("type", [
  envelope("ask.received", "marketplace", z.object({ ask: askSchema }).strict()),
  envelope("quote.created", "marketplace", z.object({ quote: quoteSchema }).strict()),
  envelope("hold.placed", "marketplace", z.object({ hold: holdSchema }).strict()),
  envelope("hold.released", "marketplace", z.object({ hold_id: holdIdSchema }).strict()),
  envelope("hold.expired", "marketplace", z.object({ hold_id: holdIdSchema }).strict()),
  envelope("payment.confirmed", "marketplace", z.object({ payment: paymentSchema }).strict()),
  envelope("payment.declined", "marketplace", z.object({ payment: paymentSchema }).strict()),
  envelope(
    "allocation.reserved",
    "fleet",
    z.object({ allocation_id: allocationIdSchema, hold_id: holdIdSchema }).strict(),
  ),
  envelope("allocation.released", "fleet", z.object({ allocation_id: allocationIdSchema }).strict()),
  envelope("server.boot.started", "fleet", z.object({ server_id: serverIdSchema }).strict()),
  envelope(
    "server.boot.step",
    "fleet",
    z.object({ server_id: serverIdSchema, name: bootStepNameSchema, state: stepStateSchema }).strict(),
  ),
  envelope(
    "server.boot.failed",
    "fleet",
    z
      .object({
        server_id: serverIdSchema,
        name: bootStepNameSchema,
        message: z.string().min(1).max(240),
      })
      .strict(),
  ),
  envelope(
    "server.joinable",
    "fleet",
    z.object({ server_id: serverIdSchema, join_address: joinAddressSchema }).strict(),
  ),
  envelope("server.stopped", "fleet", z.object({ server_id: serverIdSchema }).strict()),
  envelope("catalog.published", "platform", z.object({ snapshot_id: snapshotIdSchema }).strict()),
  envelope(
    "runtime.completed",
    "platform",
    z
      .object({
        purpose: runtimePurposeSchema,
        latency_ms: z.number().int().nonnegative(),
        response_model: z.string().min(1).max(120),
      })
      .strict(),
  ),
  envelope(
    "timing.mark",
    "faces",
    z
      .object({
        run_id: runIdSchema,
        name: z.enum([
          "ask_submitted",
          "first_token",
          "quote_shown",
          "hold_placed",
          "payment_confirmed",
          "joinable",
        ]),
        source: z.enum(["model", "tool", "api", "infra", "user"]),
        at: instantSchema,
        duration_ms: z.number().int().nonnegative().nullable(),
      })
      .strict(),
  ),
])
export type SlipEvent = z.infer<typeof eventSchema>

export const eventTypes = [
  "ask.received",
  "quote.created",
  "hold.placed",
  "hold.released",
  "hold.expired",
  "payment.confirmed",
  "payment.declined",
  "allocation.reserved",
  "allocation.released",
  "server.boot.started",
  "server.boot.step",
  "server.boot.failed",
  "server.joinable",
  "server.stopped",
  "catalog.published",
  "runtime.completed",
  "timing.mark",
] as const
