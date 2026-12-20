import {
  askSchema,
  bookingIdSchema,
  createAskRequestSchema,
  createHoldRequestSchema,
  createPaymentRequestSchema,
  createQuoteRequestSchema,
  errorSchema,
  eventSchema,
  holdIdSchema,
  mintAskId,
  mintAuditId,
  mintEventId,
  mintHoldId,
  type ErrorCode,
  type RequestId,
  type SlipEvent,
  type TenantId,
} from "@slipworks/contracts"
import { scopedKey } from "./fleet.ts"
import {
  buildQuote,
  capturedPayment,
  declinedPayment,
  expireOrder,
  holdExpired,
  noteAuthorization,
  noteServer,
  noteTrial,
  openQuote,
  placeHold,
  project,
  quoteExpired,
  releaseOrder,
  sameSpec,
  settleJoinable,
  stubSessionPrice,
  type Order,
} from "./order.ts"
import {
  NexusError,
  PortError,
  SpecError,
  type CatalogPort,
  type FleetPort,
  type NexusPort,
  type Session,
  type StripePort,
  type WebhookNotice,
} from "./ports.ts"
import {
  findReplay,
  marketAuditSchema,
  putOrder,
  remember,
  rememberWebhook,
  type MarketAudit,
  type MarketState,
} from "./store.ts"

export class CheckoutError extends Error {
  readonly status: number
  readonly code: ErrorCode

  constructor(status: number, code: ErrorCode, message: string) {
    super(message)
    this.name = "CheckoutError"
    this.status = status
    this.code = code
  }
}

export type Trail = {
  audits: MarketAudit[]
  events: SlipEvent[]
}

export type CheckoutDeps = {
  now: () => string
  catalog: CatalogPort
  nexus: NexusPort
  fleet: FleetPort
  stripe: StripePort
  paymentMethod: string
  persist: () => void
}

type Caller = Session & {
  token: string
  requestId: RequestId
}

function errorResult(status: number, code: ErrorCode, message: string, requestId: RequestId): { status: number; body: unknown } {
  return {
    status,
    body: errorSchema.parse({ error: { code, message, request_id: requestId } }),
  }
}

function memberAudit(
  caller: Caller,
  action: MarketAudit["action"],
  subject: MarketAudit["subject"],
  summary: string,
  at: string,
): MarketAudit {
  return marketAuditSchema.parse({
    id: mintAuditId(),
    at,
    tenant_id: caller.tenantId,
    actor: { kind: "member", id: caller.memberId },
    action,
    subject,
    request_id: caller.requestId,
    summary,
  })
}

function systemAudit(
  requestId: RequestId,
  tenantId: TenantId | null,
  action: "webhook.apply" | "webhook.ignore",
  subjectId: string,
  summary: string,
  at: string,
): MarketAudit {
  return marketAuditSchema.parse({
    id: mintAuditId(),
    at,
    tenant_id: tenantId,
    actor: { kind: "system", id: "marketplace" },
    action,
    subject: { type: "booking", id: subjectId },
    request_id: requestId,
    summary,
  })
}

function emit(
  type: SlipEvent["type"],
  tenantId: TenantId,
  correlationId: SlipEvent["correlation_id"],
  data: SlipEvent["data"],
  at: string,
): SlipEvent {
  return eventSchema.parse({
    id: mintEventId(),
    type,
    occurred_at: at,
    tenant_id: tenantId,
    correlation_id: correlationId,
    producer: "marketplace",
    data,
  })
}

function orderByQuote(state: MarketState, tenantId: TenantId, quoteId: string): Order | undefined {
  return state.orders.find((order) => order.tenant_id === tenantId && order.quote.id === quoteId)
}

function orderByHold(state: MarketState, tenantId: TenantId, holdId: string): Order | undefined {
  return state.orders.find((order) => order.tenant_id === tenantId && order.hold?.id === holdId)
}

function orderByStripe(state: MarketState, stripeId: string): Order | undefined {
  return state.orders.find((order) => order.stripe_id === stripeId)
}

export function createAsk(state: MarketState, deps: CheckoutDeps, caller: Caller, json: unknown, trail: Trail): { status: number; body: unknown } {
  const parsed = createAskRequestSchema.safeParse(json)
  if (!parsed.success) throw new CheckoutError(400, "invalid", "ask body is invalid")
  const at = deps.now()
  const ask = askSchema.parse({
    id: mintAskId(),
    tenant_id: caller.tenantId,
    text: parsed.data.text,
    input_mode: parsed.data.input_mode,
    submitted_at: at,
  })
  state.asks.push(ask)
  trail.audits.push(memberAudit(caller, "ask.create", { type: "ask", id: ask.id }, "recorded an ask", at))
  trail.events.push(emit("ask.received", ask.tenant_id, ask.id, { ask }, at))
  return { status: 200, body: ask }
}

export async function createQuote(
  state: MarketState,
  deps: CheckoutDeps,
  caller: Caller,
  json: unknown,
  trail: Trail,
): Promise<{ status: number; body: unknown }> {
  const parsed = createQuoteRequestSchema.safeParse(json)
  if (!parsed.success) throw new CheckoutError(400, "invalid", "quote body is invalid")
  const ask = state.asks.find((item) => item.id === parsed.data.ask_id && item.tenant_id === caller.tenantId)
  if (!ask) throw new CheckoutError(404, "not_found", "ask not found")

  let entry
  try {
    entry = await deps.catalog.sellableStub()
  } catch (error) {
    if (error instanceof PortError) throw new CheckoutError(503, "invalid", "catalog is unavailable")
    throw error
  }
  if (!entry) throw new CheckoutError(409, "catalog_not_sellable", "the Stub is not sellable")

  let spec
  try {
    spec = await deps.nexus.readSpec(ask.text)
  } catch (error) {
    if (error instanceof NexusError) throw new CheckoutError(503, "nexus_unavailable", "Fireworks Nexus is unavailable.")
    if (error instanceof SpecError) throw new CheckoutError(400, "invalid", "the ask did not yield a server spec")
    throw error
  }
  if (!sameSpec(spec, parsed.data)) throw new CheckoutError(400, "invalid", "ask does not match the quote")
  const price = stubSessionPrice(entry, parsed.data.players)
  if (price === null) throw new CheckoutError(400, "invalid", "players are outside the Stub band")

  const at = deps.now()
  const quote = buildQuote({
    ask,
    catalogEntryId: entry.id,
    players: parsed.data.players,
    startAt: parsed.data.start_at,
    endAt: parsed.data.end_at,
    priceCents: price,
    now: at,
  })
  const order = openQuote(ask, quote)
  putOrder(state, order)
  trail.audits.push(
    memberAudit(caller, "quote.create", { type: "booking", id: order.id }, `quoted the Stub at ${price} cents`, at),
  )
  trail.events.push(emit("quote.created", order.tenant_id, ask.id, { quote }, at))
  return { status: 200, body: project(order) }
}

export async function createHold(
  state: MarketState,
  deps: CheckoutDeps,
  caller: Caller,
  json: unknown,
  trail: Trail,
): Promise<{ status: number; body: unknown }> {
  const parsed = createHoldRequestSchema.safeParse(json)
  if (!parsed.success) throw new CheckoutError(400, "invalid", "hold body is invalid")
  const order = orderByQuote(state, caller.tenantId, parsed.data.quote_id)
  if (!order) throw new CheckoutError(404, "not_found", "quote not found")
  if (order.phase === "held") return { status: 200, body: project(order) }
  if (order.phase !== "quoted") throw new CheckoutError(409, "conflict", "quote is not open")
  if (quoteExpired(order, deps.now())) throw new CheckoutError(409, "hold_expired", "the quote expired")

  const requestedHold = mintHoldId()
  let reserved
  try {
    reserved = await deps.fleet.reserve({
      token: caller.token,
      holdId: requestedHold,
      catalogEntryId: order.quote.catalog_entry_id,
      idempotencyKey: scopedKey("reserve", order.quote.id),
    })
  } catch (error) {
    if (error instanceof PortError) throw new CheckoutError(409, "conflict", "fleet could not reserve a berth")
    throw error
  }

  const at = deps.now()
  const held = placeHold(order, reserved.holdId, reserved.allocationId, at)
  putOrder(state, held)
  const hold = held.hold
  if (!hold) throw new CheckoutError(500, "invalid", "marketplace failed")
  trail.audits.push(memberAudit(caller, "hold.place", { type: "hold", id: hold.id }, "placed a hold", at))
  trail.events.push(emit("hold.placed", held.tenant_id, held.id, { hold }, at))
  return { status: 200, body: project(held) }
}

async function releaseStripe(deps: CheckoutDeps, order: Order): Promise<"canceled" | "refunded" | "none"> {
  if (!order.stripe_id) return "none"
  try {
    return await deps.stripe.release({ id: order.stripe_id, idempotencyKey: `release_${order.stripe_id}` })
  } catch (error) {
    if (error instanceof PortError) throw new CheckoutError(503, "invalid", "Stripe test mode is unavailable")
    throw error
  }
}

async function releaseFleet(deps: CheckoutDeps, caller: Caller, order: Order): Promise<void> {
  if (!order.allocation_id) return
  try {
    await deps.fleet.release({
      token: caller.token,
      allocationId: order.allocation_id,
      idempotencyKey: scopedKey("free", order.allocation_id),
    })
  } catch (error) {
    if (error instanceof PortError) return
    throw error
  }
}

export async function releaseHold(
  state: MarketState,
  deps: CheckoutDeps,
  caller: Caller,
  holdId: string,
  trail: Trail,
): Promise<{ status: number; body: unknown }> {
  const parsed = holdIdSchema.safeParse(holdId)
  if (!parsed.success) throw new CheckoutError(404, "not_found", "hold not found")
  const order = orderByHold(state, caller.tenantId, parsed.data)
  if (!order?.hold) throw new CheckoutError(404, "not_found", "hold not found")
  if (order.phase === "released") return { status: 200, body: project(order) }
  if (order.phase !== "held") throw new CheckoutError(409, "conflict", "booking can no longer be released")

  const outcome = await releaseStripe(deps, order)
  await releaseFleet(deps, caller, order)
  const at = deps.now()
  const released = releaseOrder(order, outcome)
  putOrder(state, released)
  if (order.stripe_id) {
    trail.audits.push(memberAudit(caller, "payment.release", { type: "booking", id: order.id }, "released a payment hold", at))
  }
  trail.audits.push(memberAudit(caller, "hold.release", { type: "hold", id: order.hold.id }, "released a hold", at))
  trail.events.push(emit("hold.released", released.tenant_id, released.id, { hold_id: order.hold.id }, at))
  return { status: 200, body: project(released) }
}

export function getBooking(
  state: MarketState,
  deps: CheckoutDeps,
  caller: Caller,
  bookingId: string,
  trail: Trail,
): { status: number; body: unknown } {
  const parsed = bookingIdSchema.safeParse(bookingId)
  if (!parsed.success) throw new CheckoutError(404, "not_found", "booking not found")
  const order = state.orders.find((item) => item.id === parsed.data && item.tenant_id === caller.tenantId)
  if (!order) throw new CheckoutError(404, "not_found", "booking not found")
  if (!holdExpired(order, deps.now()) || !order.hold) return { status: 200, body: project(order) }
  const at = deps.now()
  const expired = expireOrder(order)
  putOrder(state, expired)
  trail.audits.push(memberAudit(caller, "hold.expire", { type: "hold", id: order.hold.id }, "expired a hold", at))
  trail.events.push(emit("hold.expired", expired.tenant_id, expired.id, { hold_id: order.hold.id }, at))
  return { status: 200, body: project(expired) }
}

function rememberResult(
  state: MarketState,
  scope: string,
  requestHash: string,
  status: number,
  body: unknown,
): { status: number; body: unknown } {
  remember(state, { key: scope, request_hash: requestHash, status, body })
  return { status, body }
}

function expireIfDue(
  state: MarketState,
  deps: CheckoutDeps,
  caller: Caller,
  order: Order,
  scope: string,
  requestHash: string,
  trail: Trail,
): { status: number; body: unknown } | null {
  if (order.phase !== "expired" && !(order.phase === "held" && holdExpired(order, deps.now()))) return null
  if (order.phase === "held" && order.hold) {
    const at = deps.now()
    const expired = expireOrder(order)
    putOrder(state, expired)
    trail.audits.push(memberAudit(caller, "hold.expire", { type: "hold", id: order.hold.id }, "expired a hold", at))
    trail.events.push(emit("hold.expired", expired.tenant_id, expired.id, { hold_id: order.hold.id }, at))
  }
  const result = errorResult(409, "hold_expired", "the hold expired", caller.requestId)
  return rememberResult(state, scope, requestHash, result.status, result.body)
}

async function failBoot(
  state: MarketState,
  deps: CheckoutDeps,
  caller: Caller,
  order: Order,
  scope: string,
  requestHash: string,
  trail: Trail,
): Promise<{ status: number; body: unknown }> {
  const outcome = await releaseStripe(deps, order)
  await releaseFleet(deps, caller, order)
  const at = deps.now()
  const released = releaseOrder(order, outcome)
  putOrder(state, released)
  if (order.stripe_id) {
    trail.audits.push(memberAudit(caller, "payment.release", { type: "booking", id: order.id }, "released a payment hold", at))
  }
  if (order.hold) {
    trail.audits.push(memberAudit(caller, "hold.release", { type: "hold", id: order.hold.id }, "released a hold", at))
    trail.events.push(emit("hold.released", released.tenant_id, released.id, { hold_id: order.hold.id }, at))
  }
  const result = errorResult(409, "conflict", "boot failed and the hold was released", caller.requestId)
  return rememberResult(state, scope, requestHash, result.status, result.body)
}

export async function createPayment(
  state: MarketState,
  deps: CheckoutDeps,
  caller: Caller,
  json: unknown,
  idempotencyKey: string | null,
  requestHash: string,
  trail: Trail,
): Promise<{ status: number; body: unknown }> {
  if (idempotencyKey === null) throw new CheckoutError(400, "invalid", "idempotency key is required")
  const scope = `${caller.tenantId} ${idempotencyKey}`
  const replay = findReplay(state, scope, requestHash)
  if (replay === "conflict") throw new CheckoutError(409, "conflict", "idempotency key was used with a different body")
  if (replay) return { status: replay.status, body: replay.body }

  const parsed = createPaymentRequestSchema.safeParse(json)
  if (!parsed.success) throw new CheckoutError(400, "invalid", "payment body is invalid")
  const order = orderByHold(state, caller.tenantId, parsed.data.hold_id)
  if (!order) throw new CheckoutError(404, "not_found", "hold not found")
  if (order.server_id && !order.stripe_id && order.phase === "held") {
    throw new CheckoutError(409, "conflict", "this hold is a free trial")
  }
  if (order.phase === "joinable" || order.phase === "booting" || order.phase === "captured") {
    return rememberResult(state, scope, requestHash, 200, project(order))
  }
  const due = expireIfDue(state, deps, caller, order, scope, requestHash, trail)
  if (due) return due
  if (order.phase !== "held" || !order.hold) throw new CheckoutError(409, "conflict", "booking is not held")
  const hold = order.hold

  let current = order
  if (!current.stripe_id) {
    let authorized
    try {
      authorized = await deps.stripe.authorize({
        amountCents: current.quote.price_cents,
        idempotencyKey: `auth_${current.tenant_id}_${idempotencyKey}`,
        paymentMethod: deps.paymentMethod,
        bookingId: current.id,
        holdId: hold.id,
        tenantId: current.tenant_id,
      })
    } catch (error) {
      if (error instanceof PortError) throw new CheckoutError(503, "invalid", "Stripe test mode is unavailable")
      throw error
    }
    if (!authorized.ok) {
      const at = deps.now()
      const payment = declinedPayment(current, idempotencyKey)
      trail.audits.push(memberAudit(caller, "payment.decline", { type: "payment", id: payment.id }, "declined a payment", at))
      trail.events.push(emit("payment.declined", current.tenant_id, current.id, { payment }, at))
      const result = errorResult(402, "payment_declined", "the card was declined", caller.requestId)
      return rememberResult(state, scope, requestHash, result.status, result.body)
    }
    const at = deps.now()
    current = noteAuthorization(current, authorized.id, idempotencyKey)
    putOrder(state, current)
    trail.audits.push(memberAudit(caller, "payment.authorize", { type: "booking", id: current.id }, "authorized a payment hold", at))
    deps.persist()
  }

  if (!current.hold || !current.payment_id) throw new CheckoutError(409, "conflict", "booking is not held")
  if (!current.server_id) {
    let boot
    try {
      boot = await deps.fleet.boot({
        token: caller.token,
        holdId: current.hold.id,
        catalogEntryId: current.quote.catalog_entry_id,
        idempotencyKey: scopedKey("boot", idempotencyKey),
        paymentId: current.payment_id,
        players: current.quote.players,
        endsAt: current.quote.end_at,
      })
    } catch (error) {
      if (error instanceof PortError) return failBoot(state, deps, caller, current, scope, requestHash, trail)
      throw error
    }
    if (boot.outcome === "failed") return failBoot(state, deps, caller, current, scope, requestHash, trail)
    current = noteServer(current, boot.serverId)
    putOrder(state, current)
    deps.persist()
  }

  if (holdExpired(current, deps.now()) && current.hold) {
    await releaseStripe(deps, current)
    await releaseFleet(deps, caller, current)
    const at = deps.now()
    const expired = expireOrder(current)
    putOrder(state, expired)
    trail.audits.push(memberAudit(caller, "hold.expire", { type: "hold", id: current.hold.id }, "expired a hold", at))
    trail.events.push(emit("hold.expired", expired.tenant_id, expired.id, { hold_id: current.hold.id }, at))
    const result = errorResult(409, "hold_expired", "the hold expired", caller.requestId)
    return rememberResult(state, scope, requestHash, result.status, result.body)
  }

  if (current.stripe_status !== "succeeded") {
    if (!current.stripe_id) throw new CheckoutError(409, "conflict", "booking is not held")
    try {
      await deps.stripe.capture({ id: current.stripe_id, idempotencyKey: `capture_${idempotencyKey}` })
    } catch (error) {
      if (error instanceof PortError) throw new CheckoutError(503, "invalid", "Stripe test mode is unavailable")
      throw error
    }
  }

  const at = deps.now()
  const payment = capturedPayment(current, current.pay_key ?? idempotencyKey)
  const settled = settleJoinable(current, payment)
  putOrder(state, settled)
  trail.audits.push(memberAudit(caller, "payment.capture", { type: "payment", id: payment.id }, "captured a payment", at))
  trail.events.push(emit("payment.confirmed", settled.tenant_id, settled.id, { payment }, at))
  return rememberResult(state, scope, requestHash, 200, project(settled))
}

function trialEnvelope(order: Order, serverId: string): { trial: true; charge_cents: 0; booking: ReturnType<typeof project>; server_id: string } {
  return { trial: true, charge_cents: 0, booking: project(order), server_id: serverId }
}

export async function createTrial(
  state: MarketState,
  deps: CheckoutDeps,
  caller: Caller,
  json: unknown,
  idempotencyKey: string | null,
  requestHash: string,
  trail: Trail,
): Promise<{ status: number; body: unknown }> {
  if (idempotencyKey === null) throw new CheckoutError(400, "invalid", "idempotency key is required")
  const scope = `${caller.tenantId} trial ${idempotencyKey}`
  const replay = findReplay(state, scope, requestHash)
  if (replay === "conflict") throw new CheckoutError(409, "conflict", "idempotency key was used with a different body")
  if (replay) return { status: replay.status, body: replay.body }

  const parsed = createPaymentRequestSchema.safeParse(json)
  if (!parsed.success) throw new CheckoutError(400, "invalid", "trial body is invalid")
  const order = orderByHold(state, caller.tenantId, parsed.data.hold_id)
  if (!order) throw new CheckoutError(404, "not_found", "hold not found")
  if (order.stripe_id) throw new CheckoutError(409, "conflict", "this hold already has a Stripe authorization")
  const due = expireIfDue(state, deps, caller, order, scope, requestHash, trail)
  if (due) return due
  if (order.phase !== "held" || !order.hold) throw new CheckoutError(409, "conflict", "booking is not held")

  let current = order.payment_id ? order : noteTrial(order, idempotencyKey)
  putOrder(state, current)
  if (current.server_id) {
    const at = deps.now()
    trail.audits.push(memberAudit(caller, "trial.start", { type: "booking", id: current.id }, "returned an existing free trial", at))
    return rememberResult(state, scope, requestHash, 200, trialEnvelope(current, current.server_id))
  }
  if (!current.hold || !current.payment_id) throw new CheckoutError(409, "conflict", "booking is not held")

  let boot
  try {
    boot = await deps.fleet.boot({
      token: caller.token,
      holdId: current.hold.id,
      catalogEntryId: current.quote.catalog_entry_id,
      idempotencyKey: scopedKey("boot", idempotencyKey),
      paymentId: current.payment_id,
      players: current.quote.players,
      endsAt: current.quote.end_at,
    })
  } catch (error) {
    if (error instanceof PortError) return failBoot(state, deps, caller, current, scope, requestHash, trail)
    throw error
  }
  if (boot.outcome === "failed") return failBoot(state, deps, caller, current, scope, requestHash, trail)

  current = noteServer(current, boot.serverId)
  putOrder(state, current)
  const at = deps.now()
  trail.audits.push(memberAudit(caller, "trial.start", { type: "booking", id: current.id }, "started a free trial", at))
  return rememberResult(state, scope, requestHash, 200, trialEnvelope(current, boot.serverId))
}

function ignoreWebhook(
  state: MarketState,
  requestId: RequestId,
  notice: WebhookNotice,
  tenantId: TenantId | null,
  subjectId: string,
  summary: string,
  at: string,
  trail: Trail,
): { status: number; body: unknown } {
  rememberWebhook(state, notice.id)
  trail.audits.push(systemAudit(requestId, tenantId, "webhook.ignore", subjectId, summary, at))
  return { status: 200, body: { received: true } }
}

export function applyWebhook(
  state: MarketState,
  deps: CheckoutDeps,
  notice: WebhookNotice,
  requestId: RequestId,
  trail: Trail,
): { status: number; body: unknown } {
  if (state.webhook_ids.includes(notice.id)) return { status: 200, body: { received: true } }
  const at = deps.now()
  const subject = notice.paymentIntentId ?? "webhook"
  if (notice.livemode || !notice.paymentIntentId) {
    return ignoreWebhook(state, requestId, notice, null, subject, "ignored a webhook", at, trail)
  }
  const order = orderByStripe(state, notice.paymentIntentId)
  if (!order) return ignoreWebhook(state, requestId, notice, null, subject, "ignored an unknown payment", at, trail)
  if (notice.tenantId && notice.tenantId !== order.tenant_id) {
    return ignoreWebhook(state, requestId, notice, order.tenant_id, order.id, "ignored a mismatched tenant", at, trail)
  }
  if (notice.bookingId && notice.bookingId !== order.id) {
    return ignoreWebhook(state, requestId, notice, order.tenant_id, order.id, "ignored a mismatched booking", at, trail)
  }

  switch (notice.kind) {
    case "succeeded": {
      if (notice.amount !== order.quote.price_cents) {
        return ignoreWebhook(state, requestId, notice, order.tenant_id, order.id, "ignored a mismatched amount", at, trail)
      }
      if (order.phase === "joinable" || order.phase === "booting" || order.phase === "captured") {
        return ignoreWebhook(state, requestId, notice, order.tenant_id, order.id, "ignored a settled booking", at, trail)
      }
      if (order.phase !== "held" || !order.server_id || !order.pay_key || !order.hold || !order.stripe_id || !order.payment_id) {
        return ignoreWebhook(state, requestId, notice, order.tenant_id, order.id, "ignored a payment that is not ready", at, trail)
      }
      const payment = capturedPayment(order, order.pay_key)
      const settled = settleJoinable(order, payment)
      putOrder(state, settled)
      rememberWebhook(state, notice.id)
      trail.audits.push(systemAudit(requestId, order.tenant_id, "webhook.apply", order.id, "settled a payment from a webhook", at))
      trail.events.push(emit("payment.confirmed", settled.tenant_id, settled.id, { payment }, at))
      return { status: 200, body: { received: true } }
    }
    case "canceled": {
      if (order.phase !== "held" || !order.hold) {
        return ignoreWebhook(state, requestId, notice, order.tenant_id, order.id, "ignored a cancel for a closed booking", at, trail)
      }
      const released = releaseOrder(order, "canceled")
      putOrder(state, released)
      rememberWebhook(state, notice.id)
      trail.audits.push(systemAudit(requestId, order.tenant_id, "webhook.apply", order.id, "released a hold from a webhook", at))
      trail.events.push(emit("hold.released", released.tenant_id, released.id, { hold_id: order.hold.id }, at))
      return { status: 200, body: { received: true } }
    }
    case "failed": {
      if (order.phase !== "held" || !order.hold || !order.pay_key) {
        return ignoreWebhook(state, requestId, notice, order.tenant_id, order.id, "ignored a decline for a closed booking", at, trail)
      }
      const payment = declinedPayment(order, order.pay_key)
      rememberWebhook(state, notice.id)
      trail.audits.push(systemAudit(requestId, order.tenant_id, "webhook.apply", order.id, "recorded a declined payment", at))
      trail.events.push(emit("payment.declined", order.tenant_id, order.id, { payment }, at))
      return { status: 200, body: { received: true } }
    }
    case "other":
      return ignoreWebhook(state, requestId, notice, order.tenant_id, order.id, "ignored a webhook", at, trail)
    default: {
      const unreachable: never = notice.kind
      throw new CheckoutError(400, "invalid", String(unreachable))
    }
  }
}
