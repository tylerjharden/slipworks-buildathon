import { z } from "zod"
import {
  askSchema,
  bookingIdSchema,
  bookingSchema,
  canTransition,
  holdSchema,
  idempotencyKeySchema,
  instantSchema,
  mintBookingId,
  mintPaymentId,
  mintQuoteId,
  paymentIdSchema,
  paymentSchema,
  quoteSchema,
  serverIdSchema,
  type AllocationId,
  type Ask,
  type Booking,
  type BookingStatus,
  type HoldId,
  type Payment,
  type Quote,
  type ServerId,
} from "@slipworks/contracts"

export const QUOTE_TTL_MS = 15 * 60 * 1000
export const HOLD_TTL_MS = 10 * 60 * 1000

const instantText = z.string().min(1).max(40)

const specObjectSchema = z
  .object({
    players: z.coerce.number().int().min(1).max(64),
    start_at: instantText,
    end_at: instantText,
  })
  .passthrough()

export type ServerSpec = {
  players: number
  start_at: Quote["start_at"]
  end_at: Quote["end_at"]
}

export type Phase = Extract<
  BookingStatus,
  "quoted" | "held" | "captured" | "booting" | "joinable" | "boot_failed" | "released" | "expired"
>

const stripeIdSchema = z.string().regex(/^pi_[A-Za-z0-9_]{1,64}$/)
const allocationIdSchema = z.custom<AllocationId>(
  (value) => typeof value === "string" && /^al_[0-9a-f]{32}$/.test(value),
)

export const orderSchema = z
  .object({
    id: bookingIdSchema,
    tenant_id: askSchema.shape.tenant_id,
    ask: askSchema,
    quote: quoteSchema,
    hold: holdSchema.nullable(),
    payment: paymentSchema.nullable(),
    payment_id: paymentIdSchema.nullable(),
    server_id: serverIdSchema.nullable(),
    allocation_id: allocationIdSchema.nullable(),
    phase: z.enum(["quoted", "held", "captured", "booting", "joinable", "boot_failed", "released", "expired"]),
    stripe_id: stripeIdSchema.nullable(),
    stripe_status: z.enum(["requires_capture", "succeeded", "canceled"]).nullable(),
    pay_key: idempotencyKeySchema.nullable(),
    refunded: z.boolean(),
  })
  .strict()
  .refine((order) => (order.phase === "quoted") === (order.hold === null), { path: ["hold"] })
  .refine((order) => order.phase !== "held" || order.hold?.status === "active", { path: ["hold"] })
  .refine((order) => order.phase !== "released" || order.hold?.status === "released", { path: ["hold"] })
  .refine((order) => order.phase !== "expired" || order.hold?.status === "expired", { path: ["hold"] })
  .refine((order) => !paidPhase(order.phase) || order.payment !== null, { path: ["payment"] })
  .refine((order) => !serverPhase(order.phase) || order.server_id !== null, { path: ["server_id"] })

export type Order = z.infer<typeof orderSchema>

export class TransitionError extends Error {
  constructor(from: string, to: string) {
    super(`cannot move from ${from} to ${to}`)
    this.name = "TransitionError"
  }
}

function paidPhase(phase: Phase): boolean {
  return phase === "captured" || phase === "booting" || phase === "joinable" || phase === "boot_failed"
}

function serverPhase(phase: Phase): boolean {
  return phase === "booting" || phase === "joinable" || phase === "boot_failed"
}

export function normalizeInstant(value: string): ServerSpec["start_at"] | null {
  const parsed = Date.parse(value)
  if (Number.isNaN(parsed)) return null
  const checked = instantSchema.safeParse(new Date(parsed).toISOString())
  return checked.success ? checked.data : null
}

export function parseServerSpec(text: string): ServerSpec | null {
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  if (start < 0 || end <= start) return null
  let json: unknown
  try {
    json = JSON.parse(text.slice(start, end + 1)) as unknown
  } catch {
    return null
  }
  const parsed = specObjectSchema.safeParse(json)
  if (!parsed.success) return null
  const startAt = normalizeInstant(parsed.data.start_at)
  const endAt = normalizeInstant(parsed.data.end_at)
  if (!startAt || !endAt || Date.parse(endAt) <= Date.parse(startAt)) return null
  return { players: parsed.data.players, start_at: startAt, end_at: endAt }
}

export function sameSpec(
  spec: ServerSpec,
  confirmed: { players: number; start_at: string; end_at: string },
): boolean {
  return (
    spec.players === confirmed.players &&
    spec.start_at === normalizeInstant(confirmed.start_at) &&
    spec.end_at === normalizeInstant(confirmed.end_at)
  )
}

export function stubSessionPrice(
  entry: { players_min: number; players_max: number; price_cents: number },
  players: number,
): number | null {
  if (players < entry.players_min || players > entry.players_max) return null
  return entry.price_cents
}

function later(instant: string, ms: number): string {
  return new Date(Date.parse(instant) + ms).toISOString()
}

export function buildQuote(input: {
  ask: Ask
  catalogEntryId: Quote["catalog_entry_id"]
  players: number
  startAt: Quote["start_at"]
  endAt: Quote["end_at"]
  priceCents: number
  now: string
}): Quote {
  return quoteSchema.parse({
    id: mintQuoteId(),
    ask_id: input.ask.id,
    tenant_id: input.ask.tenant_id,
    catalog_entry_id: input.catalogEntryId,
    slug: "stub",
    players: input.players,
    start_at: input.startAt,
    end_at: input.endAt,
    price_cents: input.priceCents,
    currency: "USD",
    created_at: input.now,
    valid_until: later(input.now, QUOTE_TTL_MS),
  })
}

export function openQuote(ask: Ask, quote: Quote): Order {
  if (quote.ask_id !== ask.id || quote.tenant_id !== ask.tenant_id) {
    throw new TransitionError("ask", "quoted")
  }
  return orderSchema.parse({
    id: mintBookingId(),
    tenant_id: ask.tenant_id,
    ask,
    quote,
    hold: null,
    payment: null,
    payment_id: null,
    server_id: null,
    allocation_id: null,
    phase: "quoted",
    stripe_id: null,
    stripe_status: null,
    pay_key: null,
    refunded: false,
  })
}

function move(order: Order, to: Phase, patch: Partial<Order>): Order {
  if (order.phase !== to && !canTransition(order.phase, to)) throw new TransitionError(order.phase, to)
  return orderSchema.parse({ ...order, ...patch, phase: to })
}

export function placeHold(order: Order, holdId: HoldId, allocationId: AllocationId, now: string): Order {
  const hold = holdSchema.parse({
    id: holdId,
    quote_id: order.quote.id,
    tenant_id: order.tenant_id,
    placed_at: now,
    expires_at: later(now, HOLD_TTL_MS),
    status: "active",
  })
  return move(order, "held", { hold, allocation_id: allocationId })
}

export function noteAuthorization(order: Order, stripeId: string, payKey: string): Order {
  if (order.phase !== "held") throw new TransitionError(order.phase, "held")
  return orderSchema.parse({
    ...order,
    stripe_id: stripeIdSchema.parse(stripeId),
    stripe_status: "requires_capture",
    pay_key: idempotencyKeySchema.parse(payKey),
    payment_id: order.payment_id ?? mintPaymentId(),
  })
}

export function noteTrial(order: Order, payKey: string): Order {
  if (order.phase !== "held") throw new TransitionError(order.phase, "held")
  return orderSchema.parse({
    ...order,
    pay_key: idempotencyKeySchema.parse(payKey),
    payment_id: order.payment_id ?? mintPaymentId(),
  })
}

export function noteServer(order: Order, serverId: ServerId): Order {
  if (order.phase !== "held") throw new TransitionError(order.phase, "held")
  return orderSchema.parse({ ...order, server_id: serverId })
}

export function capturedPayment(order: Order, payKey: string): Payment {
  if (!order.hold || !order.stripe_id || !order.payment_id) throw new TransitionError(order.phase, "captured")
  return paymentSchema.parse({
    id: order.payment_id,
    hold_id: order.hold.id,
    tenant_id: order.tenant_id,
    provider: "stripe_test",
    provider_ref: order.stripe_id,
    amount_cents: order.quote.price_cents,
    currency: "USD",
    status: "captured",
    idempotency_key: payKey,
  })
}

export function declinedPayment(order: Order, payKey: string): Payment {
  if (!order.hold) throw new TransitionError(order.phase, "held")
  return paymentSchema.parse({
    id: mintPaymentId(),
    hold_id: order.hold.id,
    tenant_id: order.tenant_id,
    provider: "stripe_test",
    provider_ref: null,
    amount_cents: order.quote.price_cents,
    currency: "USD",
    status: "declined",
    idempotency_key: payKey,
  })
}

export function settleJoinable(order: Order, payment: Payment): Order {
  let next = order
  if (next.phase === "held") {
    if (!next.hold) throw new TransitionError(next.phase, "captured")
    next = move(next, "captured", {
      payment,
      hold: holdSchema.parse({ ...next.hold, status: "consumed" }),
      stripe_status: "succeeded",
      pay_key: payment.idempotency_key,
    })
  }
  if (next.phase === "captured") next = move(next, "booting", {})
  if (next.phase === "booting") next = move(next, "joinable", {})
  if (next.phase !== "joinable") throw new TransitionError(order.phase, "joinable")
  return next
}

export function releaseOrder(order: Order, outcome: "canceled" | "refunded" | "none"): Order {
  if (order.phase === "released") return order
  if (!order.hold) throw new TransitionError(order.phase, "released")
  return move(order, "released", {
    hold: holdSchema.parse({ ...order.hold, status: "released" }),
    stripe_status: outcome === "canceled" ? "canceled" : order.stripe_status,
    refunded: outcome === "refunded" || order.refunded,
  })
}

export function expireOrder(order: Order): Order {
  if (order.phase === "expired") return order
  if (!order.hold) throw new TransitionError(order.phase, "expired")
  return move(order, "expired", {
    hold: holdSchema.parse({ ...order.hold, status: "expired" }),
  })
}

export function holdExpired(order: Order, now: string): boolean {
  return order.phase === "held" && order.hold !== null && Date.parse(now) >= Date.parse(order.hold.expires_at)
}

export function quoteExpired(order: Order, now: string): boolean {
  return order.phase === "quoted" && Date.parse(now) >= Date.parse(order.quote.valid_until)
}

function need<T>(value: T | null, phase: string): T {
  if (value === null) throw new TransitionError(phase, "project")
  return value
}

export function project(order: Order): Booking {
  const core = { id: order.id, tenant_id: order.tenant_id }
  switch (order.phase) {
    case "quoted":
      return bookingSchema.parse({ ...core, status: "quoted", ask: order.ask, quote: order.quote })
    case "held":
      return bookingSchema.parse({
        ...core,
        status: "held",
        ask: order.ask,
        quote: order.quote,
        hold: need(order.hold, order.phase),
      })
    case "captured":
      return bookingSchema.parse({
        ...core,
        status: "captured",
        quote: order.quote,
        hold: need(order.hold, order.phase),
        payment: need(order.payment, order.phase),
      })
    case "booting":
      return bookingSchema.parse({
        ...core,
        status: "booting",
        payment: need(order.payment, order.phase),
        server_id: need(order.server_id, order.phase),
      })
    case "joinable":
      return bookingSchema.parse({
        ...core,
        status: "joinable",
        payment: need(order.payment, order.phase),
        server_id: need(order.server_id, order.phase),
      })
    case "boot_failed":
      return bookingSchema.parse({
        ...core,
        status: "boot_failed",
        payment: need(order.payment, order.phase),
        server_id: need(order.server_id, order.phase),
      })
    case "released":
      return bookingSchema.parse({
        ...core,
        status: "released",
        quote: order.quote,
        hold: need(order.hold, order.phase),
      })
    case "expired":
      return bookingSchema.parse({
        ...core,
        status: "expired",
        quote: order.quote,
        hold: need(order.hold, order.phase),
      })
    default: {
      const unreachable: never = order.phase
      throw new TransitionError(String(unreachable), "project")
    }
  }
}
