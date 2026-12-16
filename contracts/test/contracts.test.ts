import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import {
  allocationSchema,
  askIdSchema,
  createAllocationRequestSchema,
  askSchema,
  buildOpenApi,
  canTransition,
  catalogSnapshotSchema,
  createQuoteRequestSchema,
  eventSchema,
  faceFor,
  holdSchema,
  notSoldEntrySchema,
  paymentSchema,
  quoteSchema,
  runtimeRequestSchema,
  sellableEntrySchema,
  serverSchema,
  tenantIdSchema,
} from "../src/index.ts"

const fixturePath = new URL("../fixtures/full-path.json", import.meta.url)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readFixture(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(fixturePath, "utf8"))
  if (!isRecord(parsed)) {
    throw new Error("full-path fixture is not an object")
  }
  return parsed
}

const fixture = readFixture()

function section(name: string): unknown {
  if (!Object.hasOwn(fixture, name)) {
    throw new Error(`missing ${name}`)
  }
  return fixture[name]
}

test("full path fixture parses", () => {
  askSchema.parse(section("ask"))
  quoteSchema.parse(section("quote"))
  holdSchema.parse(section("hold"))
  paymentSchema.parse(section("payment"))
  allocationSchema.parse(section("allocation"))
  const booting = serverSchema.parse(section("server_booting"))
  const joinable = serverSchema.parse(section("server_joinable"))
  assert.equal(booting.phase, "booting")
  assert.equal(joinable.phase, "joinable")
  if (joinable.phase === "joinable") {
    assert.equal(joinable.join_address, "join.example:30000")
  }
  const events = section("events")
  assert.ok(Array.isArray(events))
  const types = events.map((event) => eventSchema.parse(event).type)
  assert.deepEqual(types, [
    "ask.received",
    "quote.created",
    "hold.placed",
    "payment.confirmed",
    "server.boot.started",
    "server.joinable",
  ])
})

test("reserve stays the short body and boot carries the payment window", () => {
  const holdId = "hd_4123456789abcdef0123456789abcdef"
  const catalogId = "cat_8123456789abcdef0123456789abcdef"
  const reserve = createAllocationRequestSchema.parse({
    hold_id: holdId,
    catalog_entry_id: catalogId,
    pool: "A",
    intent: "reserve",
  })
  assert.equal(reserve.intent, "reserve")
  const boot = createAllocationRequestSchema.parse({
    hold_id: holdId,
    catalog_entry_id: catalogId,
    pool: "A",
    intent: "boot",
    payment_id: "py_5123456789abcdef0123456789abcdef",
    players: 6,
    ends_at: "2026-12-17T01:00:00.000Z",
  })
  assert.equal(boot.intent, "boot")
  if (boot.intent !== "boot") return
  assert.equal(boot.players, 6)
  assert.equal(boot.idle_stop_minutes, undefined)
  assert.equal(
    createAllocationRequestSchema.safeParse({
      hold_id: holdId,
      catalog_entry_id: catalogId,
      pool: "A",
      intent: "boot",
    }).success,
    false,
  )
  assert.equal(
    createAllocationRequestSchema.safeParse({
      hold_id: holdId,
      catalog_entry_id: catalogId,
      pool: "A",
      intent: "reserve",
      payment_id: "py_5123456789abcdef0123456789abcdef",
    }).success,
    false,
  )
})

test("booking moves ask, quote, pay, boot, then join", () => {
  assert.equal(canTransition("quoted", "held"), true)
  assert.equal(canTransition("held", "captured"), true)
  assert.equal(canTransition("captured", "booting"), true)
  assert.equal(canTransition("booting", "joinable"), true)
  assert.equal(canTransition("captured", "joinable"), false)
  assert.equal(canTransition("joinable", "quoted"), false)
})

test("a quote cannot name a price or a game other than the Stub", () => {
  const body = {
    ask_id: "ask_2123456789abcdef0123456789abcdef",
    players: 6,
    start_at: "2026-12-16T21:00:00.000Z",
    end_at: "2026-12-17T01:00:00.000Z",
    price_cents: 1,
  }
  assert.equal(createQuoteRequestSchema.safeParse(body).success, false)
  const quote = quoteSchema.parse(section("quote"))
  assert.equal(quoteSchema.safeParse({ ...quote, slug: "other" }).success, false)
})

test("unsold catalog rows cannot carry a price, and the Stub price is at least one cent", () => {
  const unsold = notSoldEntrySchema.safeParse({
    status: "not_sold",
    id: "cat_8123456789abcdef0123456789abcdef",
    berth: "02",
    slug: "open-berth",
    label: "Coming later",
    monogram: "OP",
    players_min: null,
    players_max: null,
    boot_seconds: null,
    price_cents: 240,
    currency: "USD",
    image_ref: null,
  })
  assert.equal(unsold.success, false)
  const stub = sellableEntrySchema.parse({
    status: "sellable",
    id: "cat_8123456789abcdef0123456789abcdef",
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
  assert.equal(sellableEntrySchema.safeParse({ ...stub, price_cents: 0 }).success, false)
})

test("the runtime request rejects a caller-supplied model", () => {
  const parsed = runtimeRequestSchema.safeParse({
    purpose: "ping",
    input: "Reply with the single word ready.",
    model: "auto",
  })
  assert.equal(parsed.success, false)
})

test("a hold cannot last longer than 10 minutes and payment is stripe test only", () => {
  const hold = holdSchema.parse(section("hold"))
  assert.equal(
    holdSchema.safeParse({ ...hold, expires_at: "2026-12-16T20:20:10.000Z" }).success,
    false,
  )
  const payment = paymentSchema.parse(section("payment"))
  assert.equal(paymentSchema.safeParse({ ...payment, provider: "stripe_live" }).success, false)
})

test("snapshot ids are the prefix of the content hash", () => {
  const hash = "ab".repeat(32)
  assert.equal(hash.length, 64)
  const bad = catalogSnapshotSchema.safeParse({
    id: "snap_0123456789abcdef0123456789abcdef",
    published_at: "2026-12-16T20:00:00.000Z",
    content_hash: hash,
    entries: [],
  })
  assert.equal(bad.success, false)
  const good = catalogSnapshotSchema.safeParse({
    id: `snap_${hash.slice(0, 32)}`,
    published_at: "2026-12-16T20:00:00.000Z",
    content_hash: hash,
    entries: [],
  })
  assert.equal(good.success, true)
})

test("an ask id is not a tenant id", () => {
  const tenant = tenantIdSchema.parse("tn_0123456789abcdef0123456789abcdef")
  assert.equal(askIdSchema.safeParse(tenant).success, false)
})

test("player tenants use the yard face and studio tenants use the stage face", () => {
  assert.equal(faceFor("player"), "yard")
  assert.equal(faceFor("studio"), "stage")
})

test("openapi.json matches the schemas", () => {
  const fresh = `${JSON.stringify(buildOpenApi(), null, 2)}\n`
  const disk = readFileSync(new URL("../openapi.json", import.meta.url), "utf8")
  assert.equal(disk, fresh)
  const document: unknown = JSON.parse(disk)
  assert.ok(document !== null && typeof document === "object")
  const paths = Reflect.get(document, "paths")
  assert.ok(paths !== null && typeof paths === "object")
  assert.deepEqual(Object.keys(paths).sort(), [
    "/health",
    "/v1/allocations",
    "/v1/allocations/{allocation_id}/release",
    "/v1/asks",
    "/v1/audit",
    "/v1/bookings/{booking_id}",
    "/v1/catalog",
    "/v1/catalog/publish",
    "/v1/holds",
    "/v1/holds/{hold_id}/release",
    "/v1/payments",
    "/v1/quotes",
    "/v1/runtime/complete",
    "/v1/servers/{server_id}",
    "/v1/servers/{server_id}/stop",
    "/v1/tenants",
    "/v1/tenants/{tenant_id}",
  ])
})
