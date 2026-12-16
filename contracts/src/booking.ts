import { z } from "zod"
import {
  askIdSchema,
  bookingIdSchema,
  catalogIdSchema,
  holdIdSchema,
  idempotencyKeySchema,
  instantSchema,
  millisBetween,
  paymentIdSchema,
  positiveCentsSchema,
  quoteIdSchema,
  serverIdSchema,
  tenantIdSchema,
  usdSchema,
} from "./primitives.ts"

export const inputModeSchema = z.enum(["text", "voice"])

export const askSchema = z
  .object({
    id: askIdSchema,
    tenant_id: tenantIdSchema,
    text: z.string().min(1).max(2_000),
    input_mode: inputModeSchema,
    submitted_at: instantSchema,
  })
  .strict()
export type Ask = z.infer<typeof askSchema>

export const createAskRequestSchema = z
  .object({
    text: z.string().min(1).max(2_000),
    input_mode: inputModeSchema,
  })
  .strict()

export const quoteSchema = z
  .object({
    id: quoteIdSchema,
    ask_id: askIdSchema,
    tenant_id: tenantIdSchema,
    catalog_entry_id: catalogIdSchema,
    slug: z.literal("stub"),
    players: z.number().int().min(1).max(64),
    start_at: instantSchema,
    end_at: instantSchema,
    price_cents: positiveCentsSchema,
    currency: usdSchema,
    valid_until: instantSchema,
    created_at: instantSchema,
  })
  .strict()
  .refine((quote) => millisBetween(quote.start_at, quote.end_at) > 0)
  .refine((quote) => millisBetween(quote.created_at, quote.valid_until) > 0)
export type Quote = z.infer<typeof quoteSchema>

export const createQuoteRequestSchema = z
  .object({
    ask_id: askIdSchema,
    players: z.number().int().min(1).max(64),
    start_at: instantSchema,
    end_at: instantSchema,
  })
  .strict()
  .refine((quote) => millisBetween(quote.start_at, quote.end_at) > 0)

export const holdStatusSchema = z.enum(["active", "released", "expired", "consumed"])

export const holdSchema = z
  .object({
    id: holdIdSchema,
    quote_id: quoteIdSchema,
    tenant_id: tenantIdSchema,
    placed_at: instantSchema,
    expires_at: instantSchema,
    status: holdStatusSchema,
  })
  .strict()
  .refine((hold) => {
    const window = millisBetween(hold.placed_at, hold.expires_at)
    return window > 0 && window <= 10 * 60 * 1000
  })
export type Hold = z.infer<typeof holdSchema>

export const createHoldRequestSchema = z
  .object({
    quote_id: quoteIdSchema,
  })
  .strict()

export const paymentStatusSchema = z.enum(["processing", "captured", "declined"])

export const paymentSchema = z
  .object({
    id: paymentIdSchema,
    hold_id: holdIdSchema,
    tenant_id: tenantIdSchema,
    provider: z.literal("stripe_test"),
    provider_ref: z.string().regex(/^pi_[A-Za-z0-9_]{1,64}$/).nullable(),
    amount_cents: positiveCentsSchema,
    currency: usdSchema,
    status: paymentStatusSchema,
    idempotency_key: idempotencyKeySchema,
  })
  .strict()
export type Payment = z.infer<typeof paymentSchema>

export const createPaymentRequestSchema = z
  .object({
    hold_id: holdIdSchema,
  })
  .strict()

export const bookingStatuses = [
  "quoted",
  "held",
  "captured",
  "booting",
  "joinable",
  "boot_failed",
  "stopped",
  "expired",
  "released",
] as const

export const bookingStatusSchema = z.enum(bookingStatuses)
export type BookingStatus = z.infer<typeof bookingStatusSchema>

export const bookingEdges = {
  quoted: ["held", "expired"],
  held: ["captured", "expired", "released"],
  captured: ["booting"],
  booting: ["joinable", "boot_failed"],
  boot_failed: ["booting", "stopped"],
  joinable: ["stopped"],
  stopped: [],
  expired: [],
  released: [],
} as const satisfies Record<BookingStatus, readonly BookingStatus[]>

export function canTransition(from: BookingStatus, to: BookingStatus): boolean {
  const next: readonly BookingStatus[] = bookingEdges[from]
  return next.includes(to)
}

const bookingCore = {
  id: bookingIdSchema,
  tenant_id: tenantIdSchema,
}

export const bookingSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("quoted"), ...bookingCore, ask: askSchema, quote: quoteSchema }).strict(),
  z
    .object({
      status: z.literal("held"),
      ...bookingCore,
      ask: askSchema,
      quote: quoteSchema,
      hold: holdSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal("captured"),
      ...bookingCore,
      quote: quoteSchema,
      hold: holdSchema,
      payment: paymentSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal("booting"),
      ...bookingCore,
      payment: paymentSchema,
      server_id: serverIdSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal("joinable"),
      ...bookingCore,
      payment: paymentSchema,
      server_id: serverIdSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal("boot_failed"),
      ...bookingCore,
      payment: paymentSchema,
      server_id: serverIdSchema,
    })
    .strict(),
  z.object({ status: z.literal("stopped"), ...bookingCore, server_id: serverIdSchema }).strict(),
  z.object({ status: z.literal("expired"), ...bookingCore, quote: quoteSchema, hold: holdSchema }).strict(),
  z.object({ status: z.literal("released"), ...bookingCore, quote: quoteSchema, hold: holdSchema }).strict(),
])
export type Booking = z.infer<typeof bookingSchema>
