import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import Stripe from "stripe"
import {
  bookingSchema,
  mintCatalogId,
  mintMemberId,
  mintTenantId,
  mintToken,
  sellableEntrySchema,
} from "@slipworks/contracts"
import { httpFleet } from "../src/fleet.ts"
import { fireworksNexus, NEXUS_CHAT_URL } from "../src/nexus.ts"
import { type Session } from "../src/ports.ts"
import { startMarketplace } from "../src/server.ts"
import { isTestSecret, stripePort } from "../src/stripe.ts"
import { startFleet, type FleetMode } from "./fleet-fixture.ts"

const SECRET = process.env.STRIPE_SECRET_KEY ?? ""
const NEXUS = process.env.FIREWORKS_NEXUS_API_KEY ?? ""
const stripeOn = isTestSecret(SECRET)
const recordNexus = process.env.SLIPWORKS_RECORD_NEXUS === "1" && NEXUS.length > 0
const START = "2026-12-16T21:00:00.000Z"
const END = "2026-12-17T01:00:00.000Z"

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

test("records one Fireworks Nexus quote", { skip: !recordNexus, timeout: 30_000 }, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "slipworks-nexus-"))
  const token = mintToken()
  const session: Session = { tenantId: mintTenantId(), memberId: mintMemberId() }
  const proof: { status: number; model: string; text: string }[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const response = await fetch(input, init)
    const clone = response.clone()
    const payload: unknown = await clone.json()
    if (typeof payload === "object" && payload !== null && "model" in payload && "choices" in payload) {
      const model = payload.model
      const choices = payload.choices
      const first = Array.isArray(choices) ? choices[0] : undefined
      const message = typeof first === "object" && first !== null && "message" in first ? first.message : undefined
      const text = typeof message === "object" && message !== null && "content" in message ? message.content : ""
      if (typeof model === "string" && typeof text === "string") proof.push({ status: response.status, model, text })
    }
    return response
  }
  const market = await startMarketplace({
    dataDir,
    port: 0,
    deps: {
      now: () => new Date().toISOString(),
      sessions: { async authenticate(got) { return got === token ? session : null } },
      catalog: { async sellableStub() { return entry } },
      nexus: fireworksNexus(NEXUS, fetchImpl),
      fleet: httpFleet("http://127.0.0.1:9"),
      stripe: { async authorize() { return { ok: false } }, async capture() {}, async release() { return "canceled" } },
      webhookSecret: "",
      paymentMethod: "pm_card_visa",
    },
  })
  try {
    const asked = await fetch(`${market.url}/v1/asks`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ text: `6 players from ${START} until ${END}`, input_mode: "text" }),
    })
    const ask: unknown = await asked.json()
    assert.equal(asked.status, 200)
    assert.ok(typeof ask === "object" && ask !== null && "id" in ask)
    const quoted = await fetch(`${market.url}/v1/quotes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ ask_id: ask.id, players: 6, start_at: START, end_at: END }),
    })
    assert.equal(quoted.status, 200)
    const booking = bookingSchema.parse(await quoted.json())
    assert.equal(booking.status, "quoted")
    if (booking.status !== "quoted") return
    assert.equal(booking.quote.price_cents, 240)
    const seen = proof[0]
    if (!seen) throw new Error("nexus response was not recorded")
    const recorded = {
      endpoint: NEXUS_CHAT_URL,
      request_model: "auto",
      http_status: seen.status,
      response_model: seen.model.split(NEXUS).join("[redacted]"),
      text: (seen.text.length > 200 ? seen.text.slice(0, 200) : seen.text).split(NEXUS).join("[redacted]"),
      prompt_stored: false,
      recorded_at: new Date().toISOString(),
    }
    const serialized = `${JSON.stringify(recorded, null, 2)}\n`
    assert.equal(serialized.includes(NEXUS), false)
    const proofDir = new URL("../proof/", import.meta.url)
    mkdirSync(proofDir, { recursive: true })
    writeFileSync(new URL("nexus-quote.json", proofDir), serialized)
  } finally {
    await market.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test("captures a Stripe test PaymentIntent only after boot", { skip: !stripeOn, timeout: 90_000 }, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "slipworks-stripe-"))
  const token = mintToken()
  const tenantId = mintTenantId()
  const session: Session = { tenantId, memberId: mintMemberId() }
  let bootPhase: FleetMode = "joinable"
  const bootGate: { open: (() => void) | null } = { open: null }
  const fleet = await startFleet({
    tenantId,
    token,
    mode: () => bootPhase,
    trace: [],
    password: "joinpassword",
    gate: () => new Promise<void>((resolve) => { bootGate.open = resolve }),
  })
  const market = await startMarketplace({
    dataDir,
    port: 0,
    deps: {
      now: () => new Date().toISOString(),
      sessions: { async authenticate(got) { return got === token ? session : null } },
      catalog: { async sellableStub() { return entry } },
      nexus: { async readSpec() { return { players: 6, start_at: START, end_at: END } } },
      fleet: httpFleet(fleet.url),
      stripe: stripePort(SECRET),
      webhookSecret: "",
      paymentMethod: process.env.STRIPE_TEST_PAYMENT_METHOD ?? "pm_card_visa",
    },
  })
  const stripe = new Stripe(SECRET)
  const intents: string[] = []
  try {
    const first = await holdQuote(market.url, token)
    const pending = pay(market.url, token, first.holdId, "pay-live-ok")
    const stripeId = await waitForIntent(dataDir)
    intents.push(stripeId)
    const before = await stripe.paymentIntents.retrieve(stripeId)
    assert.equal(before.status, "requires_capture")
    assert.equal(before.amount, 240)
    assert.equal(before.capture_method, "manual")
    bootGate.open?.()
    const paid = await pending
    assert.equal(paid.status, 200)
    const booking = bookingSchema.parse(await paid.json())
    assert.equal(booking.status, "joinable")
    if (booking.status !== "joinable") return
    assert.equal(booking.payment.status, "captured")
    assert.equal(booking.payment.amount_cents, 240)
    const after = await stripe.paymentIntents.retrieve(stripeId)
    assert.equal(after.status, "succeeded")

    bootPhase = "failed"
    const second = await holdQuote(market.url, token)
    const failing = pay(market.url, token, second.holdId, "pay-live-fail")
    const failedId = await waitForIntent(dataDir, stripeId)
    intents.push(failedId)
    const uncaptured = await stripe.paymentIntents.retrieve(failedId)
    assert.equal(uncaptured.status, "requires_capture")
    bootGate.open?.()
    const failed = await failing
    assert.equal(failed.status, 409)
    const released = bookingSchema.parse(await (await fetch(`${market.url}/v1/bookings/${second.bookingId}`, {
      headers: { authorization: `Bearer ${token}` },
    })).json())
    assert.equal(released.status, "released")
    const canceled = await stripe.paymentIntents.retrieve(failedId)
    assert.equal(canceled.status, "canceled")
  } finally {
    bootGate.open?.()
    for (const id of intents) {
      try {
        await stripe.paymentIntents.cancel(id)
      } catch {
        continue
      }
    }
    await market.close()
    await fleet.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})

async function pay(url: string, token: string, holdId: string, key: string): Promise<Response> {
  return fetch(`${url}/v1/payments`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      "idempotency-key": key,
    },
    body: JSON.stringify({ hold_id: holdId }),
  })
}

async function holdQuote(url: string, token: string): Promise<{ holdId: string; bookingId: string }> {
  const asked = await fetch(`${url}/v1/asks`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ text: "6 players tonight", input_mode: "text" }),
  })
  const ask: unknown = await asked.json()
  assert.ok(typeof ask === "object" && ask !== null && "id" in ask && typeof ask.id === "string")
  const quoted = await fetch(`${url}/v1/quotes`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ ask_id: ask.id, players: 6, start_at: START, end_at: END }),
  })
  const quote = bookingSchema.parse(await quoted.json())
  assert.equal(quote.status, "quoted")
  if (quote.status !== "quoted") throw new Error("quote was not created")
  const held = await fetch(`${url}/v1/holds`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ quote_id: quote.quote.id }),
  })
  const booking = bookingSchema.parse(await held.json())
  assert.equal(booking.status, "held")
  if (booking.status !== "held") throw new Error("hold was not placed")
  return { holdId: booking.hold.id, bookingId: booking.id }
}

async function waitForIntent(dataDir: string, previous: string | null = null): Promise<string> {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(dataDir, "state.json"), "utf8"))
      if (typeof parsed === "object" && parsed !== null && "orders" in parsed && Array.isArray(parsed.orders)) {
        for (const order of parsed.orders) {
          if (typeof order !== "object" || order === null || !("stripe_id" in order) || !("stripe_status" in order)) continue
          if (order.stripe_status === "requires_capture" && typeof order.stripe_id === "string" && order.stripe_id !== previous) {
            return order.stripe_id
          }
        }
      }
    } catch {
      // The checkpoint file is written after authorize.
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error("payment hold was not stored")
}
