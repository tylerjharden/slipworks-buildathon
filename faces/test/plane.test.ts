import assert from "node:assert/strict"
import test from "node:test"
import {
  allocationSchema,
  bookingSchema,
  catalogSnapshotSchema,
  createQuoteRequestSchema,
  errorSchema,
  mintRequestId,
  passwordSchema,
  serverSchema,
} from "@slipworks/contracts"
import { quoteCents, yardSnapshot } from "../lib/catalog.ts"
import { dispatch, publicBody } from "../lib/dispatch.ts"
import { PlaneError } from "../lib/errors.ts"
import { createPlane } from "../lib/plane.ts"

const START = "2026-12-17T01:00:00.000Z"
const END = "2026-12-17T05:00:00.000Z"
const SECRET = "pw-should-never-appear"

function clocked() {
  let clock = Date.parse("2026-12-16T15:14:00.000Z")
  const plane = createPlane({ now: () => new Date(clock), stepMs: 1000 })
  return {
    plane,
    advance(ms: number) {
      clock += ms
    },
  }
}

function player(plane: ReturnType<typeof createPlane>) {
  const created = plane.createTenant({ kind: "player", name: "You", owner_label: "You" }, mintRequestId())
  return created.token
}

test("a four hour stub quote is 240 cents and the caller cannot set a price", () => {
  const { plane } = clocked()
  const token = player(plane)
  const ask = plane.createAsk(token, { text: "6 friends, tonight", input_mode: "text" }, mintRequestId())
  const extra = createQuoteRequestSchema.safeParse({
    ask_id: ask.id,
    players: 6,
    start_at: START,
    end_at: END,
    price_cents: 1,
  })
  assert.equal(extra.success, false)
  const booking = plane.createQuote(
    token,
    { ask_id: ask.id, players: 6, start_at: START, end_at: END },
    mintRequestId(),
  )
  assert.equal(booking.status, "quoted")
  if (booking.status !== "quoted") return
  assert.equal(booking.quote.price_cents, 240)
  assert.equal(quoteCents(240, 4), 240)
  assert.equal(bookingSchema.safeParse(booking).success, true)
})

test("ask, quote, hold, pay, and boot reach join.example", () => {
  const { plane, advance } = clocked()
  const token = player(plane)
  const ask = plane.createAsk(token, { text: "6 friends, tonight", input_mode: "text" }, mintRequestId())
  const quoted = plane.createQuote(
    token,
    { ask_id: ask.id, players: 6, start_at: START, end_at: END },
    mintRequestId(),
  )
  assert.equal(quoted.status, "quoted")
  if (quoted.status !== "quoted") return
  const held = plane.createHold(token, { quote_id: quoted.quote.id }, mintRequestId(), "hold-1")
  assert.equal(held.body.status, "held")
  if (held.body.status !== "held") return
  const paid = plane.pay(token, { hold_id: held.body.hold.id }, mintRequestId(), "pay-1", "capture", 30)
  assert.equal(paid.status, 200)
  const booting = bookingSchema.parse(paid.body)
  assert.equal(booting.status, "booting")
  if (booting.status !== "booting") return
  const early = plane.getServer(token, booting.server_id)
  assert.equal(early.phase, "booting")
  advance(1000)
  const mid = plane.getServer(token, booting.server_id)
  assert.equal(mid.phase, "booting")
  if (mid.phase === "booting") {
    assert.equal(mid.steps[0]?.state, "done")
    assert.equal(mid.steps[1]?.state, "active")
  }
  advance(5000)
  const ready = serverSchema.parse(plane.getServer(token, booting.server_id))
  assert.equal(ready.phase, "joinable")
  if (ready.phase !== "joinable") return
  assert.equal(ready.join_address, "join.example:30000")
  assert.equal(passwordSchema.safeParse(ready.password).success, true)
  assert.equal(ready.password.includes(SECRET), false)
  const booking = plane.getBooking(token, quoted.id, mintRequestId())
  assert.equal(booking.status, "joinable")
  const replay = plane.pay(token, { hold_id: held.body.hold.id }, mintRequestId(), "pay-1", "capture", 30)
  assert.deepEqual(replay.body, paid.body)
  const actions = plane.auditFor(token).map((record) => record.action)
  for (const action of ["ask.create", "quote.create", "hold.place", "allocation.reserve", "payment.capture", "allocation.boot"]) {
    assert.equal(actions.includes(action), true, action)
  }
  const dumped = JSON.stringify(plane.auditFor(token))
  assert.equal(dumped.includes("password"), false)
  assert.equal(dumped.includes(ready.password), false)
  assert.equal(dumped.includes(token), false)
})

test("another tenant cannot read the booking or the server", () => {
  const { plane, advance } = clocked()
  const token = player(plane)
  const other = player(plane)
  const ask = plane.createAsk(token, { text: "solo", input_mode: "text" }, mintRequestId())
  const quoted = plane.createQuote(
    token,
    { ask_id: ask.id, players: 1, start_at: START, end_at: "2026-12-17T02:00:00.000Z" },
    mintRequestId(),
  )
  assert.equal(quoted.status, "quoted")
  if (quoted.status !== "quoted") return
  assert.throws(() => plane.getBooking(other, quoted.id, mintRequestId()), (error: unknown) => {
    assert.ok(error instanceof PlaneError)
    assert.equal(error.status, 404)
    return true
  })
  const held = plane.createHold(token, { quote_id: quoted.quote.id }, mintRequestId(), "hold-iso")
  const paid = plane.pay(token, { hold_id: held.body.status === "held" ? held.body.hold.id : "" }, mintRequestId(), "pay-iso", "capture", 30)
  const booking = bookingSchema.parse(paid.body)
  assert.equal(booking.status, "booting")
  if (booking.status !== "booting") return
  advance(6000)
  assert.throws(() => plane.getServer(other, booking.server_id), (error: unknown) => {
    assert.ok(error instanceof PlaneError)
    assert.equal(error.status, 404)
    return true
  })
})

test("a declined card leaves the hold active", () => {
  const { plane } = clocked()
  const token = player(plane)
  const ask = plane.createAsk(token, { text: "solo", input_mode: "text" }, mintRequestId())
  const quoted = plane.createQuote(
    token,
    { ask_id: ask.id, players: 1, start_at: START, end_at: "2026-12-17T02:00:00.000Z" },
    mintRequestId(),
  )
  assert.equal(quoted.status, "quoted")
  if (quoted.status !== "quoted") return
  const held = plane.createHold(token, { quote_id: quoted.quote.id }, mintRequestId(), "hold-decline")
  assert.throws(
    () =>
      plane.pay(
        token,
        { hold_id: held.body.status === "held" ? held.body.hold.id : "" },
        mintRequestId(),
        "pay-decline",
        "decline",
        30,
      ),
    (error: unknown) => {
      assert.ok(error instanceof PlaneError)
      assert.equal(error.code, "payment_declined")
      assert.equal(error.status, 402)
      return true
    },
  )
  const booking = plane.getBooking(token, quoted.id, mintRequestId())
  assert.equal(booking.status, "held")
  assert.throws(
    () =>
      plane.pay(
        token,
        { hold_id: held.body.status === "held" ? held.body.hold.id : "" },
        mintRequestId(),
        "pay-decline",
        "decline",
        30,
      ),
    (error: unknown) => {
      assert.ok(error instanceof PlaneError)
      assert.equal(error.code, "payment_declined")
      return true
    },
  )
  assert.equal(plane.auditFor(token).filter((record) => record.action === "payment.decline").length, 1)
})

test("an expired hold cannot be paid and a quote that times out stays quoted", () => {
  const { plane, advance } = clocked()
  const token = player(plane)
  const ask = plane.createAsk(token, { text: "solo", input_mode: "text" }, mintRequestId())
  const quoted = plane.createQuote(
    token,
    { ask_id: ask.id, players: 1, start_at: START, end_at: "2026-12-17T02:00:00.000Z" },
    mintRequestId(),
  )
  assert.equal(quoted.status, "quoted")
  if (quoted.status !== "quoted") return
  advance(16 * 60 * 1000)
  assert.throws(
    () => plane.createHold(token, { quote_id: quoted.quote.id }, mintRequestId(), "hold-late"),
    (error: unknown) => {
      assert.ok(error instanceof PlaneError)
      assert.equal(error.status, 409)
      assert.equal(error.code, "conflict")
      return true
    },
  )
  assert.equal(plane.getBooking(token, quoted.id, mintRequestId()).status, "quoted")

  const { plane: fresh, advance: later } = clocked()
  const next = player(fresh)
  const secondAsk = fresh.createAsk(next, { text: "solo", input_mode: "text" }, mintRequestId())
  const second = fresh.createQuote(
    next,
    { ask_id: secondAsk.id, players: 1, start_at: START, end_at: "2026-12-17T02:00:00.000Z" },
    mintRequestId(),
  )
  assert.equal(second.status, "quoted")
  if (second.status !== "quoted") return
  const held = fresh.createHold(next, { quote_id: second.quote.id }, mintRequestId(), "hold-expire")
  later(11 * 60 * 1000)
  assert.throws(
    () =>
      fresh.pay(
        next,
        { hold_id: held.body.status === "held" ? held.body.hold.id : "" },
        mintRequestId(),
        "pay-expire",
        "capture",
        30,
      ),
    (error: unknown) => {
      assert.ok(error instanceof PlaneError)
      assert.equal(error.code, "hold_expired")
      return true
    },
  )
})

test("release, failed boot, and retry stay inside the booking edges", () => {
  const { plane, advance } = clocked()
  const token = player(plane)
  const ask = plane.createAsk(token, { text: "solo", input_mode: "text" }, mintRequestId())
  const quoted = plane.createQuote(
    token,
    { ask_id: ask.id, players: 1, start_at: START, end_at: "2026-12-17T02:00:00.000Z" },
    mintRequestId(),
  )
  assert.equal(quoted.status, "quoted")
  if (quoted.status !== "quoted") return
  const held = plane.createHold(token, { quote_id: quoted.quote.id }, mintRequestId(), "hold-rel")
  assert.equal(held.body.status, "held")
  if (held.body.status !== "held") return
  const released = plane.releaseHold(token, held.body.hold.id, mintRequestId())
  assert.equal(released.status, "released")
  const allocation = [...plane.auditFor(token)].find((record) => record.action === "hold.release")
  assert.ok(allocation)

  const again = plane.createQuote(
    token,
    { ask_id: ask.id, players: 1, start_at: START, end_at: "2026-12-17T02:00:00.000Z" },
    mintRequestId(),
  )
  assert.equal(again.status, "quoted")
  if (again.status !== "quoted") return
  const second = plane.createHold(token, { quote_id: again.quote.id }, mintRequestId(), "hold-fail")
  const paid = plane.pay(
    token,
    { hold_id: second.body.status === "held" ? second.body.hold.id : "" },
    mintRequestId(),
    "pay-fail",
    "capture",
    30,
  )
  const booting = bookingSchema.parse(paid.body)
  assert.equal(booting.status, "booting")
  if (booting.status !== "booting") return
  const failed = plane.failServer(token, booting.server_id, "health_check")
  assert.equal(failed.phase, "failed")
  if (failed.phase === "failed") assert.equal(failed.failure.step, "health_check")
  assert.equal(plane.getBooking(token, again.id, mintRequestId()).status, "boot_failed")
  assert.throws(() => plane.stopServer(token, booting.server_id, mintRequestId()), (error: unknown) => {
    assert.ok(error instanceof PlaneError)
    assert.equal(error.status, 409)
    return true
  })
  const retried = plane.retryServer(token, booting.server_id, mintRequestId())
  assert.equal(retried.phase, "booting")
  advance(6000)
  const ready = plane.getServer(token, booting.server_id)
  assert.equal(ready.phase, "joinable")
  const stopped = plane.stopServer(token, booting.server_id, mintRequestId())
  assert.equal(stopped.phase, "stopped")
  assert.equal(plane.getBooking(token, again.id, mintRequestId()).status, "stopped")
})

test("the yard catalog parses and only Stub is sellable", () => {
  const snapshot = catalogSnapshotSchema.parse(yardSnapshot)
  const sellable = snapshot.entries.filter((entry) => entry.status === "sellable")
  assert.equal(sellable.length, 1)
  assert.equal(sellable[0]?.slug, "stub")
  assert.equal(sellable[0]?.price_cents, 240)
  assert.equal(snapshot.entries.filter((entry) => entry.status === "not_sold").length, 4)
})

test("dispatch hides the session token and rejects a bad payment body", async () => {
  const { plane } = clocked()
  const created = await dispatch(plane, {
    method: "POST",
    path: "/v1/tenants",
    token: null,
    idempotencyKey: "tenant-1",
    body: { kind: "player", name: "You", owner_label: "You" },
  })
  assert.equal(created.status, 201)
  const token = isRecord(created.body) && typeof created.body.token === "string" ? created.body.token : ""
  assert.match(token, /^tok_/)
  const stripped = publicBody("POST", "/v1/tenants", created.body)
  assert.equal(JSON.stringify(stripped).includes(token), false)
  const bad = await dispatch(plane, {
    method: "POST",
    path: "/v1/payments",
    token,
    idempotencyKey: "pay-bad",
    body: { hold_id: "nope" },
  })
  assert.equal(bad.status, 400)
  assert.equal(errorSchema.safeParse(bad.body).success, true)
  const catalog = await dispatch(plane, { method: "GET", path: "/v1/catalog", token: null, idempotencyKey: null, body: null })
  assert.equal(catalog.status, 200)
  const missing = await dispatch(plane, {
    method: "GET",
    path: "/v1/bookings/bk_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    token: null,
    idempotencyKey: null,
    body: null,
  })
  assert.equal(missing.status, 401)
})

test("a reserved allocation parses when the hold is placed", () => {
  const { plane } = clocked()
  const token = player(plane)
  const ask = plane.createAsk(token, { text: "solo", input_mode: "text" }, mintRequestId())
  const quoted = plane.createQuote(
    token,
    { ask_id: ask.id, players: 1, start_at: START, end_at: "2026-12-17T02:00:00.000Z" },
    mintRequestId(),
  )
  assert.equal(quoted.status, "quoted")
  if (quoted.status !== "quoted") return
  const held = plane.createHold(token, { quote_id: quoted.quote.id }, mintRequestId(), "hold-alloc")
  const allocated = plane.allocate(
    token,
    { hold_id: held.body.status === "held" ? held.body.hold.id : "", catalog_entry_id: quoted.quote.catalog_entry_id, pool: "A", intent: "reserve" },
    mintRequestId(),
    "alloc-1",
  )
  assert.equal(allocationSchema.safeParse(allocated.body).success, true)
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
