import assert from "node:assert/strict"
import test from "node:test"
import {
  askSchema,
  bookingSchema,
  millisBetween,
  mintAllocationId,
  mintAskId,
  mintCatalogId,
  mintHoldId,
  mintServerId,
  mintTenantId,
} from "@slipworks/contracts"
import {
  QUOTE_TTL_MS,
  HOLD_TTL_MS,
  TransitionError,
  buildQuote,
  noteAuthorization,
  noteServer,
  openQuote,
  parseServerSpec,
  placeHold,
  project,
  releaseOrder,
  sameSpec,
  settleJoinable,
  stubSessionPrice,
  capturedPayment,
} from "../src/order.ts"

const NOW = "2026-12-16T20:00:00.000Z"
const START = "2026-12-16T21:00:00.000Z"
const END = "2026-12-17T01:00:00.000Z"

const band = { players_min: 1, players_max: 8, price_cents: 240 }

function ask() {
  return askSchema.parse({
    id: mintAskId(),
    tenant_id: mintTenantId(),
    text: "6 players from 2026-12-16T21:00:00.000Z until 2026-12-17T01:00:00.000Z",
    input_mode: "text",
    submitted_at: NOW,
  })
}

test("a server spec ignores price and normalizes the clock", () => {
  const spec = parseServerSpec(
    '```json\n{"players":"6","start_at":"2026-12-16T21:00:00Z","end_at":"2026-12-17T01:00:00.000Z","price":1}\n```',
  )
  assert.ok(spec)
  assert.equal(spec.players, 6)
  assert.equal(spec.start_at, START)
  assert.equal(spec.end_at, END)
  assert.equal(parseServerSpec("no json"), null)
  assert.equal(parseServerSpec('{"players":6,"start_at":"2026-12-16T22:00:00.000Z","end_at":"2026-12-16T21:00:00.000Z"}'), null)
  assert.equal(sameSpec(spec, { players: 6, start_at: START, end_at: END }), true)
  assert.equal(sameSpec(spec, { players: 2, start_at: START, end_at: END }), false)
})

test("the Stub session price does not change with the window", () => {
  assert.equal(stubSessionPrice(band, 1), 240)
  assert.equal(stubSessionPrice(band, 8), 240)
  assert.equal(stubSessionPrice(band, 9), null)
})

test("a quote lasts 15 minutes and a hold lasts 10", () => {
  const created = ask()
  const quote = buildQuote({
    ask: created,
    catalogEntryId: mintCatalogId(),
    players: 6,
    startAt: START,
    endAt: END,
    priceCents: 240,
    now: NOW,
  })
  assert.equal(millisBetween(quote.created_at, quote.valid_until), QUOTE_TTL_MS)
  const held = placeHold(openQuote(created, quote), mintHoldId(), mintAllocationId(), NOW)
  assert.ok(held.hold)
  assert.equal(millisBetween(held.hold.placed_at, held.hold.expires_at), HOLD_TTL_MS)
  assert.equal(held.hold.status, "active")
})

test("a joinable booking is the captured payment plus the server", () => {
  const created = ask()
  const quote = buildQuote({
    ask: created,
    catalogEntryId: mintCatalogId(),
    players: 6,
    startAt: START,
    endAt: END,
    priceCents: 240,
    now: NOW,
  })
  let order = placeHold(openQuote(created, quote), mintHoldId(), mintAllocationId(), NOW)
  order = noteAuthorization(order, "pi_testHold1", "pay-ok")
  order = noteServer(order, mintServerId())
  const payment = capturedPayment(order, "pay-ok")
  order = settleJoinable(order, payment)
  const booking = project(order)
  assert.equal(bookingSchema.parse(booking).status, "joinable")
  if (booking.status !== "joinable") return
  assert.equal(booking.payment.status, "captured")
  assert.equal(booking.payment.amount_cents, 240)
  assert.equal(booking.payment.provider, "stripe_test")
  assert.throws(() => releaseOrder(order, "canceled"), TransitionError)
})
