import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import Stripe from "stripe"
import {
  askSchema,
  bookingSchema,
  catalogResponseSchema,
  catalogSnapshotSchema,
  errorSchema,
  eventSchema,
  mintCatalogId,
  mintMemberId,
  mintTenantId,
  mintToken,
  pausedEntrySchema,
  sellableEntrySchema,
  type TenantId,
} from "@slipworks/contracts"
import { httpCatalog } from "../src/catalog.ts"
import { httpFleet } from "../src/fleet.ts"
import { NexusError, PortError, type Session, type StripePort } from "../src/ports.ts"
import { fileSessions } from "../src/session.ts"
import { startMarketplace } from "../src/server.ts"
import { sha256 } from "../src/store.ts"
import { startFleet, type FleetMode } from "./fleet-fixture.ts"

const NOW = "2026-12-16T20:00:00.000Z"
const START = "2026-12-16T21:00:00.000Z"
const END = "2026-12-17T01:00:00.000Z"
const SHORT_END = "2026-12-16T22:00:00.000Z"
const SECRET = "marketplace_webhook_secret"
const PASSWORD = "joinpassword"

type StripeMode = "ok" | "decline" | "capture-throws"
type Spec = { players: number; start_at: string; end_at: string }

type World = {
  url: string
  token: string
  tenantId: TenantId
  memberId: ReturnType<typeof mintMemberId>
  dataDir: string
  trace: string[]
  pools: string[]
  entryId: string
  setNow: (value: string) => void
  setSpec: (value: Spec) => void
  setMode: (value: FleetMode) => void
  setStripe: (value: StripeMode) => void
  setSellable: (value: boolean) => void
  setNexus: (value: "ok" | "down") => void
  nexusCalls: () => number
  addSession: (token: string, tenantId: TenantId, memberId: ReturnType<typeof mintMemberId>) => void
}

function scriptedStripe(trace: string[], mode: () => StripeMode): StripePort {
  let n = 0
  return {
    async authorize() {
      trace.push("authorize")
      if (mode() === "decline") return { ok: false }
      n += 1
      return { ok: true, id: `pi_hold${n}Ok` }
    },
    async capture() {
      trace.push("capture")
      if (mode() === "capture-throws") throw new Error("capture failed")
    },
    async release() {
      trace.push("release")
      return "canceled"
    },
  }
}

async function withWorld(fn: (world: World) => Promise<void>): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "slipworks-market-"))
  const token = mintToken()
  const tenantId = mintTenantId()
  const memberId = mintMemberId()
  const entry = sellableEntrySchema.parse({
    id: mintCatalogId(),
    status: "sellable",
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
  })
  const sessions = new Map<string, Session>([[token, { tenantId, memberId }]])
  const trace: string[] = []
  let now = NOW
  let spec: Spec = { players: 6, start_at: START, end_at: END }
  let mode: FleetMode = "joinable"
  let stripeMode: StripeMode = "ok"
  let sellable = true
  let nexus: "ok" | "down" = "ok"
  let nexusCalls = 0
  const fleet = await startFleet({
    tenantId,
    token,
    mode: () => mode,
    trace,
    password: PASSWORD,
  })
  const market = await startMarketplace({
    dataDir,
    port: 0,
    deps: {
      now: () => now,
      sessions: { async authenticate(got) { return sessions.get(got) ?? null } },
      catalog: { async sellableStub() { return sellable ? entry : null } },
      nexus: {
        async readSpec() {
          nexusCalls += 1
          if (nexus === "down") throw new NexusError()
          return spec
        },
      },
      fleet: httpFleet(fleet.url),
      stripe: scriptedStripe(trace, () => stripeMode),
      webhookSecret: SECRET,
      paymentMethod: "pm_card_visa",
    },
  })
  try {
    await fn({
      url: market.url,
      token,
      tenantId,
      memberId,
      dataDir,
      trace,
      pools: fleet.pools,
      entryId: entry.id,
      setNow: (value) => { now = value },
      setSpec: (value) => { spec = value },
      setMode: (value) => { mode = value },
      setStripe: (value) => { stripeMode = value },
      setSellable: (value) => { sellable = value },
      setNexus: (value) => { nexus = value },
      nexusCalls: () => nexusCalls,
      addSession: (nextToken, nextTenant, nextMember) => { sessions.set(nextToken, { tenantId: nextTenant, memberId: nextMember }) },
    })
  } finally {
    await market.close()
    await fleet.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
}

async function post(world: World, path: string, body: unknown, token = world.token, headers: Record<string, string> = {}) {
  const response = await fetch(`${world.url}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...headers },
    body: JSON.stringify(body),
  })
  return { status: response.status, json: (await response.json()) as unknown }
}

async function get(world: World, path: string, token = world.token) {
  const response = await fetch(`${world.url}${path}`, { headers: { authorization: `Bearer ${token}` } })
  return { status: response.status, json: (await response.json()) as unknown }
}

function lines(path: string): unknown[] {
  try {
    return readFileSync(path, "utf8").split("\n").filter((line) => line.length > 0).map((line) => JSON.parse(line) as unknown)
  } catch {
    return []
  }
}

async function quoted(world: World, start: string, end: string, players = 6) {
  world.setSpec({ players, start_at: start, end_at: end })
  const asked = await post(world, "/v1/asks", { text: `${players} players from ${start} until ${end}`, input_mode: "text" })
  assert.equal(asked.status, 200)
  const ask = askSchema.parse(asked.json)
  const response = await post(world, "/v1/quotes", { ask_id: ask.id, players, start_at: start, end_at: end })
  assert.equal(response.status, 200)
  const booking = bookingSchema.parse(response.json)
  assert.equal(booking.status, "quoted")
  if (booking.status !== "quoted") throw new Error("quote was not created")
  return booking
}

test("ask, quote, hold, boot, and capture", async () => {
  await withWorld(async (world) => {
    const health = await fetch(`${world.url}/health`)
    assert.equal(health.status, 200)
    assert.deepEqual(await health.json(), { ok: true })

    const first = await quoted(world, START, END)
    const second = await quoted(world, START, SHORT_END)
    assert.equal(first.quote.price_cents, 240)
    assert.equal(second.quote.price_cents, 240)
    assert.equal(first.quote.slug, "stub")
    assert.equal(Date.parse(first.quote.valid_until) - Date.parse(first.quote.created_at), 15 * 60 * 1000)

    const held = await post(world, "/v1/holds", { quote_id: first.quote.id })
    assert.equal(held.status, 200)
    const booking = bookingSchema.parse(held.json)
    assert.equal(booking.status, "held")
    if (booking.status !== "held") return
    assert.equal(Date.parse(booking.hold.expires_at) - Date.parse(booking.hold.placed_at), 10 * 60 * 1000)
    assert.deepEqual(world.pools, ["A"])

    const paid = await post(world, "/v1/payments", { hold_id: booking.hold.id }, world.token, { "idempotency-key": "pay-ok" })
    assert.equal(paid.status, 200)
    const joinable = bookingSchema.parse(paid.json)
    assert.equal(joinable.status, "joinable")
    if (joinable.status !== "joinable") return
    assert.equal(joinable.payment.status, "captured")
    assert.equal(joinable.payment.amount_cents, 240)
    assert.equal(joinable.payment.currency, "USD")
    assert.equal(joinable.payment.provider, "stripe_test")
    assert.equal(joinable.payment.idempotency_key, "pay-ok")
    assert.match(joinable.payment.provider_ref ?? "", /^pi_[A-Za-z0-9_]{1,64}$/)
    assert.deepEqual(world.trace, ["reserve", "authorize", "boot", "capture"])

    const replay = await post(world, "/v1/payments", { hold_id: booking.hold.id }, world.token, { "idempotency-key": "pay-ok" })
    assert.equal(replay.status, 200)
    const again = bookingSchema.parse(replay.json)
    assert.equal(again.id, joinable.id)
    assert.deepEqual(world.trace, ["reserve", "authorize", "boot", "capture"])

    const seen = await get(world, `/v1/bookings/${joinable.id}`)
    assert.equal(bookingSchema.parse(seen.json).status, "joinable")
    const blocked = await post(world, `/v1/holds/${booking.hold.id}/release`, {})
    assert.equal(blocked.status, 409)
    assert.equal(errorSchema.parse(blocked.json).error.code, "conflict")

    const stored = [join(world.dataDir, "state.json"), join(world.dataDir, "audit.jsonl"), join(world.dataDir, "events.jsonl")]
      .map((path) => readFileSync(path, "utf8"))
      .join("\n")
    assert.equal(stored.includes(PASSWORD), false)
    assert.equal(stored.includes(world.token), false)
    const events = lines(join(world.dataDir, "events.jsonl")).map((line) => eventSchema.parse(line).type)
    assert.ok(events.includes("ask.received"))
    assert.ok(events.includes("quote.created"))
    assert.ok(events.includes("hold.placed"))
    assert.ok(events.includes("payment.confirmed"))
  })
})

test("a failed boot releases the hold and does not capture", async () => {
  await withWorld(async (world) => {
    world.setMode("failed")
    const quote = await quoted(world, START, END)
    const held = bookingSchema.parse((await post(world, "/v1/holds", { quote_id: quote.quote.id })).json)
    assert.equal(held.status, "held")
    if (held.status !== "held") return
    const paid = await post(world, "/v1/payments", { hold_id: held.hold.id }, world.token, { "idempotency-key": "pay-fail" })
    assert.equal(paid.status, 409)
    const error = errorSchema.parse(paid.json)
    assert.equal(error.error.code, "conflict")
    assert.equal(error.error.message, "boot failed and the hold was released")
    const seen = bookingSchema.parse((await get(world, `/v1/bookings/${held.id}`)).json)
    assert.equal(seen.status, "released")
    assert.deepEqual(world.trace, ["reserve", "authorize", "boot", "release", "fleet-release"])
    const types = lines(join(world.dataDir, "events.jsonl")).map((line) => eventSchema.parse(line).type)
    assert.equal(types.includes("payment.confirmed"), false)
    assert.ok(types.includes("hold.released"))
  })
})

test("a declined card stays on the hold", async () => {
  await withWorld(async (world) => {
    world.setStripe("decline")
    const quote = await quoted(world, START, END)
    const held = bookingSchema.parse((await post(world, "/v1/holds", { quote_id: quote.quote.id })).json)
    assert.equal(held.status, "held")
    if (held.status !== "held") return
    const paid = await post(world, "/v1/payments", { hold_id: held.hold.id }, world.token, { "idempotency-key": "pay-no" })
    assert.equal(paid.status, 402)
    assert.equal(errorSchema.parse(paid.json).error.code, "payment_declined")
    assert.equal(bookingSchema.parse((await get(world, `/v1/bookings/${held.id}`)).json).status, "held")
    assert.deepEqual(world.trace, ["reserve", "authorize"])
    const types = lines(join(world.dataDir, "events.jsonl")).map((line) => eventSchema.parse(line).type)
    assert.ok(types.includes("payment.declined"))
    assert.equal(types.includes("payment.confirmed"), false)
  })
})

test("an idempotency key is required and is bound to the body", async () => {
  await withWorld(async (world) => {
    const first = await quoted(world, START, END)
    const second = await quoted(world, START, SHORT_END)
    const held = bookingSchema.parse((await post(world, "/v1/holds", { quote_id: first.quote.id })).json)
    const other = bookingSchema.parse((await post(world, "/v1/holds", { quote_id: second.quote.id })).json)
    assert.equal(held.status, "held")
    assert.equal(other.status, "held")
    if (held.status !== "held" || other.status !== "held") return
    const missing = await post(world, "/v1/payments", { hold_id: held.hold.id })
    assert.equal(missing.status, 400)
    assert.equal(errorSchema.parse(missing.json).error.code, "invalid")
    const paid = await post(world, "/v1/payments", { hold_id: held.hold.id }, world.token, { "idempotency-key": "pay-once" })
    assert.equal(paid.status, 200)
    const clash = await post(world, "/v1/payments", { hold_id: other.hold.id }, world.token, { "idempotency-key": "pay-once" })
    assert.equal(clash.status, 409)
    assert.equal(errorSchema.parse(clash.json).error.code, "conflict")
    assert.equal(bookingSchema.parse((await get(world, `/v1/bookings/${other.id}`)).json).status, "held")
    assert.equal(world.trace.filter((item) => item === "authorize").length, 1)
  })
})

test("a tenant cannot read or pay another tenant's booking", async () => {
  await withWorld(async (world) => {
    const quote = await quoted(world, START, END)
    const otherToken = mintToken()
    world.addSession(otherToken, mintTenantId(), mintMemberId())
    const hidden = await get(world, `/v1/bookings/${quote.id}`, otherToken)
    assert.equal(hidden.status, 404)
    assert.equal(errorSchema.parse(hidden.json).error.code, "not_found")
    const held = await post(world, "/v1/holds", { quote_id: quote.quote.id }, otherToken)
    assert.equal(held.status, 404)
    const missing = await fetch(`${world.url}/v1/asks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "hello", input_mode: "text" }),
    })
    assert.equal(missing.status, 401)
    assert.equal(errorSchema.parse(await missing.json()).error.code, "unauthorized")
  })
})

test("the caller cannot set the price, and the spec has to match", async () => {
  await withWorld(async (world) => {
    const asked = await post(world, "/v1/asks", { text: "6 players", input_mode: "text" })
    const ask = askSchema.parse(asked.json)
    const priced = await post(world, "/v1/quotes", { ask_id: ask.id, players: 6, start_at: START, end_at: END, price_cents: 1 })
    assert.equal(priced.status, 400)
    assert.equal(world.nexusCalls(), 0)

    world.setSpec({ players: 2, start_at: START, end_at: END })
    const mismatch = await post(world, "/v1/quotes", { ask_id: ask.id, players: 6, start_at: START, end_at: END })
    assert.equal(mismatch.status, 400)
    assert.equal(errorSchema.parse(mismatch.json).error.message, "ask does not match the quote")

    world.setSpec({ players: 9, start_at: START, end_at: END })
    const band = await post(world, "/v1/quotes", { ask_id: ask.id, players: 9, start_at: START, end_at: END })
    assert.equal(band.status, 400)
    assert.equal(errorSchema.parse(band.json).error.message, "players are outside the Stub band")

    world.setNexus("down")
    const down = await post(world, "/v1/quotes", { ask_id: ask.id, players: 6, start_at: START, end_at: END })
    assert.equal(down.status, 503)
    assert.equal(errorSchema.parse(down.json).error.code, "nexus_unavailable")

    world.setNexus("ok")
    world.setSellable(false)
    world.setSpec({ players: 6, start_at: START, end_at: END })
    const paused = await post(world, "/v1/quotes", { ask_id: ask.id, players: 6, start_at: START, end_at: END })
    assert.equal(paused.status, 409)
    assert.equal(errorSchema.parse(paused.json).error.code, "catalog_not_sellable")
  })
})

test("an expired quote stays quoted and an expired hold cannot be captured", async () => {
  await withWorld(async (world) => {
    const quote = await quoted(world, START, END)
    world.setNow("2026-12-16T20:16:00.000Z")
    const late = await post(world, "/v1/holds", { quote_id: quote.quote.id })
    assert.equal(late.status, 409)
    assert.equal(errorSchema.parse(late.json).error.code, "hold_expired")
    assert.equal(bookingSchema.parse((await get(world, `/v1/bookings/${quote.id}`)).json).status, "quoted")

    world.setNow(NOW)
    const fresh = await quoted(world, START, END)
    const held = bookingSchema.parse((await post(world, "/v1/holds", { quote_id: fresh.quote.id })).json)
    assert.equal(held.status, "held")
    if (held.status !== "held") return
    world.setNow("2026-12-16T20:11:00.000Z")
    const paid = await post(world, "/v1/payments", { hold_id: held.hold.id }, world.token, { "idempotency-key": "pay-late" })
    assert.equal(paid.status, 409)
    assert.equal(errorSchema.parse(paid.json).error.code, "hold_expired")
    assert.equal(bookingSchema.parse((await get(world, `/v1/bookings/${held.id}`)).json).status, "expired")
    assert.equal(world.trace.includes("authorize"), false)
  })
})

test("an expired hold does not boot", async () => {
  await withWorld(async (world) => {
    const quote = await quoted(world, START, END)
    const held = bookingSchema.parse((await post(world, "/v1/holds", { quote_id: quote.quote.id })).json)
    assert.equal(held.status, "held")
    if (held.status !== "held") return
    world.setNow("2026-12-16T20:11:00.000Z")
    const trial = await post(world, "/v1/trials", { hold_id: held.hold.id }, world.token, { "idempotency-key": "trial-late" })
    assert.equal(trial.status, 409)
    assert.equal(errorSchema.parse(trial.json).error.code, "hold_expired")
    assert.equal(bookingSchema.parse((await get(world, `/v1/bookings/${held.id}`)).json).status, "expired")
    assert.equal(world.trace.includes("boot"), false)
    assert.equal(world.trace.includes("authorize"), false)
    const again = await post(world, "/v1/trials", { hold_id: held.hold.id }, world.token, { "idempotency-key": "trial-late" })
    assert.equal(again.status, 409)
    assert.equal(errorSchema.parse(again.json).error.code, "hold_expired")
    assert.equal(world.trace.includes("boot"), false)
  })
})

test("fleet reserve and boot failures do not capture", async () => {
  await withWorld(async (world) => {
    world.setMode("reserve-error")
    const quote = await quoted(world, START, END)
    const reserved = await post(world, "/v1/holds", { quote_id: quote.quote.id })
    assert.equal(reserved.status, 409)
    assert.equal(bookingSchema.parse((await get(world, `/v1/bookings/${quote.id}`)).json).status, "quoted")

    world.setMode("boot-error")
    const next = await quoted(world, START, END)
    const held = bookingSchema.parse((await post(world, "/v1/holds", { quote_id: next.quote.id })).json)
    assert.equal(held.status, "held")
    if (held.status !== "held") return
    const paid = await post(world, "/v1/payments", { hold_id: held.hold.id }, world.token, { "idempotency-key": "pay-boot" })
    assert.equal(paid.status, 409)
    assert.equal(bookingSchema.parse((await get(world, `/v1/bookings/${held.id}`)).json).status, "released")
    assert.equal(world.trace.includes("capture"), false)
    assert.ok(world.trace.includes("release"))
  })
})

test("webhook signatures, duplicates, and settlement", async () => {
  await withWorld(async (world) => {
    world.setStripe("capture-throws")
    const quote = await quoted(world, START, END)
    const held = bookingSchema.parse((await post(world, "/v1/holds", { quote_id: quote.quote.id })).json)
    assert.equal(held.status, "held")
    if (held.status !== "held") return
    const paid = await post(world, "/v1/payments", { hold_id: held.hold.id }, world.token, { "idempotency-key": "pay-wh" })
    assert.equal(paid.status, 500)
    assert.equal(bookingSchema.parse((await get(world, `/v1/bookings/${held.id}`)).json).status, "held")
    const state = JSON.parse(readFileSync(join(world.dataDir, "state.json"), "utf8")) as {
      orders: { id: string; stripe_id: string; tenant_id: string }[]
    }
    const order = state.orders[0]
    assert.ok(order)
    const payload = JSON.stringify({
      id: "evt_succeeded_1",
      object: "event",
      api_version: "2026-01-28.clover",
      created: Math.floor(Date.now() / 1000),
      type: "payment_intent.succeeded",
      livemode: false,
      pending_webhooks: 1,
      request: { id: null, idempotency_key: null },
      data: {
        object: {
          id: order.stripe_id,
          object: "payment_intent",
          amount: 240,
          currency: "usd",
          metadata: { booking_id: order.id, tenant_id: order.tenant_id },
        },
      },
    })
    const bad = await fetch(`${world.url}/v1/stripe/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=deadbeef" },
      body: payload,
    })
    assert.equal(bad.status, 400)
    assert.equal(errorSchema.parse(await bad.json()).error.message, "signature is invalid")
    assert.equal(bookingSchema.parse((await get(world, `/v1/bookings/${held.id}`)).json).status, "held")

    const livePayload = payload.replace('"livemode":false', '"livemode":true').replace("evt_succeeded_1", "evt_live_1")
    const live = await fetch(`${world.url}/v1/stripe/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload: livePayload, secret: SECRET }) },
      body: livePayload,
    })
    assert.equal(live.status, 200)
    assert.equal(bookingSchema.parse((await get(world, `/v1/bookings/${held.id}`)).json).status, "held")

    const wrongAmount = payload.replace('"amount":240', '"amount":999').replace("evt_succeeded_1", "evt_amount_1")
    const mismatch = await fetch(`${world.url}/v1/stripe/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload: wrongAmount, secret: SECRET }),
      },
      body: wrongAmount,
    })
    assert.equal(mismatch.status, 200)
    assert.equal(bookingSchema.parse((await get(world, `/v1/bookings/${held.id}`)).json).status, "held")

    const good = await fetch(`${world.url}/v1/stripe/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET }),
      },
      body: payload,
    })
    assert.equal(good.status, 200)
    const settled = bookingSchema.parse((await get(world, `/v1/bookings/${held.id}`)).json)
    assert.equal(settled.status, "joinable")
    if (settled.status !== "joinable") return
    assert.equal(settled.payment.status, "captured")
    assert.equal(settled.payment.amount_cents, 240)
    const before = lines(join(world.dataDir, "audit.jsonl")).length
    const duplicate = await fetch(`${world.url}/v1/stripe/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET }),
      },
      body: payload,
    })
    assert.equal(duplicate.status, 200)
    assert.equal(lines(join(world.dataDir, "audit.jsonl")).length, before)
    assert.equal(world.trace.filter((item) => item === "capture").length, 1)

    const other = await quoted(world, START, SHORT_END)
    const second = bookingSchema.parse((await post(world, "/v1/holds", { quote_id: other.quote.id })).json)
    assert.equal(second.status, "held")
    if (second.status !== "held") return
    const failedPay = await post(world, "/v1/payments", { hold_id: second.hold.id }, world.token, { "idempotency-key": "pay-cancel" })
    assert.equal(failedPay.status, 500)
    const saved = JSON.parse(readFileSync(join(world.dataDir, "state.json"), "utf8")) as {
      orders: { id: string; stripe_id: string | null }[]
    }
    const open = saved.orders.find((item) => item.id === second.id)
    assert.ok(open?.stripe_id)
    const cancelPayload = JSON.stringify({
      id: "evt_canceled_1",
      object: "event",
      api_version: "2026-01-28.clover",
      created: Math.floor(Date.now() / 1000),
      type: "payment_intent.canceled",
      livemode: false,
      pending_webhooks: 1,
      request: { id: null, idempotency_key: null },
      data: { object: { id: open.stripe_id, object: "payment_intent", amount: 240, currency: "usd", metadata: {} } },
    })
    const canceled = await fetch(`${world.url}/v1/stripe/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload: cancelPayload, secret: SECRET }),
      },
      body: cancelPayload,
    })
    assert.equal(canceled.status, 200)
    assert.equal(bookingSchema.parse((await get(world, `/v1/bookings/${second.id}`)).json).status, "released")
    assert.equal(world.trace.filter((item) => item === "release").length, 0)
  })
})

test("releasing a hold cancels the payment authorization", async () => {
  await withWorld(async (world) => {
    world.setStripe("capture-throws")
    const quote = await quoted(world, START, END)
    const held = bookingSchema.parse((await post(world, "/v1/holds", { quote_id: quote.quote.id })).json)
    assert.equal(held.status, "held")
    if (held.status !== "held") return
    assert.equal((await post(world, "/v1/payments", { hold_id: held.hold.id }, world.token, { "idempotency-key": "pay-rel" })).status, 500)
    const released = await fetch(`${world.url}/v1/holds/${held.hold.id}/release`, {
      method: "POST",
      headers: { authorization: `Bearer ${world.token}` },
    })
    assert.equal(released.status, 200)
    assert.equal(bookingSchema.parse(await released.json()).status, "released")
    assert.ok(world.trace.includes("release"))
    const again = await fetch(`${world.url}/v1/holds/${held.hold.id}/release`, {
      method: "POST",
      headers: { authorization: `Bearer ${world.token}` },
    })
    assert.equal(again.status, 200)
    assert.equal(world.trace.filter((item) => item === "release").length, 1)
  })
})

test("a free trial boots without Stripe", async () => {
  await withWorld(async (world) => {
    const quote = await quoted(world, START, END)
    const short = await quoted(world, START, SHORT_END)
    assert.equal(quote.quote.price_cents, short.quote.price_cents)
    const held = bookingSchema.parse((await post(world, "/v1/holds", { quote_id: quote.quote.id })).json)
    assert.equal(held.status, "held")
    if (held.status !== "held") return
    const trial = await post(world, "/v1/trials", { hold_id: held.hold.id }, world.token, { "idempotency-key": "trial-1" })
    assert.equal(trial.status, 200)
    assert.equal(isRecord(trial.json) && trial.json.trial, true)
    assert.equal(isRecord(trial.json) && trial.json.charge_cents, 0)
    const booking = bookingSchema.parse(isRecord(trial.json) ? trial.json.booking : null)
    assert.equal(booking.status, "held")
    const serverId = isRecord(trial.json) && typeof trial.json.server_id === "string" ? trial.json.server_id : ""
    assert.match(serverId, /^sv_[0-9a-f]{32}$/)
    assert.deepEqual(world.trace, ["reserve", "boot"])
    const replay = await post(world, "/v1/trials", { hold_id: held.hold.id }, world.token, { "idempotency-key": "trial-1" })
    assert.equal(replay.status, 200)
    assert.equal(isRecord(replay.json) && replay.json.server_id, serverId)
    assert.deepEqual(world.trace, ["reserve", "boot"])
    const again = await post(world, "/v1/trials", { hold_id: held.hold.id }, world.token, { "idempotency-key": "trial-2" })
    assert.equal(again.status, 200)
    assert.equal(isRecord(again.json) && again.json.server_id, serverId)
    assert.deepEqual(world.trace, ["reserve", "boot"])
    const paid = await post(world, "/v1/payments", { hold_id: held.hold.id }, world.token, { "idempotency-key": "pay-after-trial" })
    assert.equal(paid.status, 409)
    assert.equal(errorSchema.parse(paid.json).error.message, "this hold is a free trial")
    const stored = readFileSync(join(world.dataDir, "audit.jsonl"), "utf8")
    assert.equal(stored.includes("started a free trial"), true)
    assert.equal(stored.includes("pi_"), false)
  })
})

test("a failed free trial releases the hold and does not call Stripe", async () => {
  await withWorld(async (world) => {
    world.setMode("failed")
    const quote = await quoted(world, START, END)
    const held = bookingSchema.parse((await post(world, "/v1/holds", { quote_id: quote.quote.id })).json)
    assert.equal(held.status, "held")
    if (held.status !== "held") return
    const trial = await post(world, "/v1/trials", { hold_id: held.hold.id }, world.token, { "idempotency-key": "trial-fail" })
    assert.equal(trial.status, 409)
    assert.equal(errorSchema.parse(trial.json).error.message, "boot failed and the hold was released")
    assert.equal(bookingSchema.parse((await get(world, `/v1/bookings/${held.id}`)).json).status, "released")
    assert.deepEqual(world.trace, ["reserve", "boot", "fleet-release"])
  })
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

test("catalog and session adapters fail closed", async () => {
  const hash = createHash("sha256").update("stub").digest("hex")
  const entry = sellableEntrySchema.parse({
    id: mintCatalogId(),
    status: "sellable",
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
  })
  const snapshot = catalogSnapshotSchema.parse({
    id: `snap_${hash.slice(0, 32)}`,
    published_at: NOW,
    content_hash: hash,
    entries: [entry],
  })
  const sellable = await httpCatalog("http://catalog.test", async () => Response.json(catalogResponseSchema.parse({ snapshot }))).sellableStub()
  assert.equal(sellable?.price_cents, 240)
  const paused = pausedEntrySchema.parse({ ...entry, status: "paused" })
  const hidden = await httpCatalog("http://catalog.test", async () => Response.json({
    snapshot: { ...snapshot, entries: [paused] },
  })).sellableStub()
  assert.equal(hidden, null)

  const dir = mkdtempSync(join(tmpdir(), "session-path-marker-"))
  const token = mintToken()
  const tenantId = mintTenantId()
  const memberId = mintMemberId()
  writeFileSync(join(dir, "state.json"), `${JSON.stringify({
    tokens: [{ hash: sha256(token), tenant_id: tenantId, member_id: memberId }],
    members: [{ id: memberId, tenant_id: tenantId }],
  })}\n`)
  assert.equal(readFileSync(join(dir, "state.json"), "utf8").includes(token), false)
  const session = await fileSessions(dir).authenticate(token)
  assert.equal(session?.tenantId, tenantId)
  assert.equal(await fileSessions(dir).authenticate(mintToken()), null)
  writeFileSync(join(dir, "state.json"), "{")
  await assert.rejects(() => fileSessions(dir).authenticate(token), PortError)

  const marketDir = mkdtempSync(join(tmpdir(), "slipworks-session-"))
  const market = await startMarketplace({
    dataDir: marketDir,
    port: 0,
    deps: {
      now: () => NOW,
      sessions: fileSessions(dir),
      catalog: { async sellableStub() { return null } },
      nexus: { async readSpec() { throw new NexusError() } },
      fleet: httpFleet("http://127.0.0.1:9"),
      stripe: { async authorize() { return { ok: false } }, async capture() {}, async release() { return "canceled" } },
      webhookSecret: "",
      paymentMethod: "pm_card_visa",
    },
  })
  try {
    const response = await fetch(`${market.url}/v1/asks`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ text: "hello", input_mode: "text" }),
    })
    assert.equal(response.status, 500)
    const body = JSON.stringify(await response.json())
    assert.equal(body.includes("session-path-marker"), false)
    assert.equal(body.includes(dir), false)
  } finally {
    await market.close()
    rmSync(dir, { recursive: true, force: true })
    rmSync(marketDir, { recursive: true, force: true })
  }
})
