import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import {
  auditListSchema,
  catalogResponseSchema,
  createTenantResponseSchema,
  errorSchema,
  healthSchema,
  publishResponseSchema,
  runtimeResponseSchema,
  tenantViewSchema,
} from "@slipworks/contracts"
import { startControlPlane } from "../src/server.ts"

const PROMPT = "Reply with the single word ready."
const API_KEY = "fw_test_key_not_real"

type Plane = {
  url: string
  dataDir: string
  close: () => Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function candidates(): unknown[] {
  const parsed: unknown = JSON.parse(readFileSync(new URL("../fixtures/catalog-candidates.json", import.meta.url), "utf8"))
  if (!isRecord(parsed) || !Array.isArray(parsed.candidates)) throw new Error("catalog fixture is invalid")
  return parsed.candidates
}

async function withPlane(
  fn: (plane: Plane) => Promise<void>,
  options?: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch },
): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "slipworks-"))
  const plane = await startControlPlane({
    dataDir,
    port: 0,
    env: options?.env ?? {},
    fetchImpl: options?.fetchImpl,
  })
  const handle: Plane = {
    url: plane.url,
    dataDir,
    close: async () => {
      await plane.close()
      rmSync(dataDir, { recursive: true, force: true })
    },
  }
  try {
    await fn(handle)
  } finally {
    await handle.close()
  }
}

async function call(url: string, path: string, init?: RequestInit): Promise<{ status: number; text: string; body: unknown }> {
  const response = await fetch(`${url}${path}`, init)
  const text = await response.text()
  return { status: response.status, text, body: text.length === 0 ? null : (JSON.parse(text) as unknown) }
}

function jsonInit(body: unknown, token?: string, key?: string): RequestInit {
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (token) headers.authorization = `Bearer ${token}`
  if (key) headers["idempotency-key"] = key
  return { method: "POST", headers, body: JSON.stringify(body) }
}

async function owner(plane: Plane, kind: "player" | "studio", name: string, key?: string): Promise<string> {
  const response = await call(plane.url, "/v1/tenants", jsonInit({ kind, name, owner_label: "owner" }, undefined, key))
  assert.equal(response.status, 201)
  return createTenantResponseSchema.parse(response.body).token
}

function gateReason(body: unknown, index: number, gate: "source" | "shape" | "sale"): string | undefined {
  const parsed = publishResponseSchema.parse(body)
  return parsed.results[index]?.gates.find((item) => item.gate === gate)?.reason
}

test("health is public and the catalog starts empty", async () => {
  await withPlane(async (plane) => {
    const health = await call(plane.url, "/health")
    assert.equal(health.status, 200)
    assert.deepEqual(healthSchema.parse(health.body), { ok: true })

    const catalog = await call(plane.url, "/v1/catalog")
    assert.equal(catalog.status, 200)
    assert.deepEqual(catalogResponseSchema.parse(catalog.body), { snapshot: null })
  })
})

test("a studio owner publishes the public fixture and the catalog hides provenance", async () => {
  await withPlane(async (plane) => {
    const token = await owner(plane, "studio", "Example Studio")
    const published = await call(plane.url, "/v1/catalog/publish", jsonInit({ candidates: candidates() }, token))
    assert.equal(published.status, 200)
    const result = publishResponseSchema.parse(published.body)
    assert.deepEqual(
      result.results.map((item) => item.disposition),
      ["omitted", "sellable", "not_sold", "not_sold", "not_sold", "not_sold", "omitted", "omitted", "omitted", "omitted"],
    )
    assert.equal(gateReason(published.body, 0, "sale"), "sale_incomplete")
    assert.equal(gateReason(published.body, 1, "sale"), "sale_ok")
    assert.equal(gateReason(published.body, 5, "sale"), "sale_not_stub")
    assert.equal(gateReason(published.body, 6, "source"), "source_rejected")
    assert.equal(gateReason(published.body, 7, "shape"), "shape_invalid")
    assert.equal(gateReason(published.body, 8, "shape"), "shape_duplicate")
    assert.equal(gateReason(published.body, 9, "source"), "source_rejected")

    const catalog = catalogResponseSchema.parse((await call(plane.url, "/v1/catalog")).body)
    assert.ok(catalog.snapshot)
    assert.equal(catalog.snapshot.entries.length, 5)
    assert.equal(catalog.snapshot.id, `snap_${catalog.snapshot.content_hash.slice(0, 32)}`)
    const stub = catalog.snapshot.entries[0]
    assert.ok(stub)
    assert.equal(stub.status, "sellable")
    if (stub.status !== "sellable") return
    assert.equal(stub.berth, "01")
    assert.equal(stub.slug, "stub")
    assert.equal(stub.price_cents, 240)
    assert.equal(stub.image_ref, "stub:1.4")
    assert.equal(stub.currency, "USD")

    const priced = catalog.snapshot.entries.find((entry) => entry.slug === "lane-d")
    assert.ok(priced)
    assert.equal(priced.status, "not_sold")
    if (priced.status !== "not_sold") return
    assert.equal(priced.price_cents, null)
    assert.equal(priced.currency, null)
    assert.equal(priced.boot_seconds, null)
    assert.equal(priced.image_ref, null)
    assert.equal(priced.players_min, null)
    assert.equal(priced.players_max, null)

    const serialized = JSON.stringify(catalog)
    for (const leak of ["first_party", "localhost", "example.com", "slipworks-first-party", "999", "public fixture", "not public"]) {
      assert.equal(serialized.includes(leak), false, leak)
    }
  })
})

test("a paused stub stays in the catalog and is not sellable", async () => {
  await withPlane(async (plane) => {
    const token = await owner(plane, "studio", "Example Studio")
    const body = {
      candidates: [
        {
          slug: "stub",
          label: "Stub",
          monogram: "ST",
          players_min: 1,
          players_max: 8,
          boot_seconds: 45,
          price_cents: 240,
          currency: "USD",
          image_ref: "stub:1.4",
          availability: "paused",
          source: { kind: "first_party", license: "slipworks-first-party", notes: "" },
        },
      ],
    }
    const published = await call(plane.url, "/v1/catalog/publish", jsonInit(body, token))
    const result = publishResponseSchema.parse(published.body)
    assert.equal(result.results[0]?.disposition, "paused")
    const catalog = catalogResponseSchema.parse((await call(plane.url, "/v1/catalog")).body)
    assert.equal(catalog.snapshot?.entries[0]?.status, "paused")
    const entry = catalog.snapshot?.entries[0]
    if (!entry || entry.status !== "paused") assert.fail("paused stub missing")
    assert.equal(entry.price_cents, 240)
  })
})

test("a player cannot publish and an anonymous caller cannot publish", async () => {
  await withPlane(async (plane) => {
    const player = await owner(plane, "player", "Example Player")
    const denied = await call(plane.url, "/v1/catalog/publish", jsonInit({ candidates: [] }, player))
    assert.equal(denied.status, 403)
    assert.equal(errorSchema.parse(denied.body).error.code, "forbidden")

    const anonymous = await call(plane.url, "/v1/catalog/publish", jsonInit({ candidates: [] }))
    assert.equal(anonymous.status, 401)
    assert.equal(errorSchema.parse(anonymous.body).error.code, "unauthorized")

    const catalog = catalogResponseSchema.parse((await call(plane.url, "/v1/catalog")).body)
    assert.equal(catalog.snapshot, null)
  })
})

test("the same catalog bytes keep one snapshot id", async () => {
  await withPlane(async (plane) => {
    const token = await owner(plane, "studio", "Example Studio")
    const payload = { candidates: candidates() }
    const first = publishResponseSchema.parse((await call(plane.url, "/v1/catalog/publish", jsonInit(payload, token, "pub-1"))).body)
    const replay = await call(plane.url, "/v1/catalog/publish", jsonInit(payload, token, "pub-1"))
    const second = publishResponseSchema.parse(replay.body)
    assert.equal(second.idempotent, true)
    assert.equal(second.snapshot.id, first.snapshot.id)

    const third = publishResponseSchema.parse((await call(plane.url, "/v1/catalog/publish", jsonInit(payload, token))).body)
    assert.equal(third.idempotent, false)
    assert.equal(third.snapshot.id, first.snapshot.id)

    const audit = auditListSchema.parse((await call(plane.url, "/v1/audit", { headers: { authorization: `Bearer ${token}` } })).body)
    assert.equal(audit.records.filter((record) => record.action === "catalog.publish").length, 2)
  })
})

test("tenants see only their own audit and their own record", async () => {
  await withPlane(async (plane) => {
    const created = await call(plane.url, "/v1/tenants", jsonInit({ kind: "studio", name: "Example Studio", owner_label: "owner" }))
    const studio = createTenantResponseSchema.parse(created.body)
    const state = readFileSync(join(plane.dataDir, "state.json"), "utf8")
    assert.equal(state.includes(studio.token), false)
    assert.equal(state.includes(createHash("sha256").update(studio.token).digest("hex")), true)
    assert.equal(readFileSync(join(plane.dataDir, "audit.jsonl"), "utf8").includes(studio.token), false)

    const other = await owner(plane, "player", "Example Player")
    await call(plane.url, "/v1/catalog/publish", jsonInit({ candidates: candidates() }, studio.token))

    const own = await call(plane.url, `/v1/tenants/${studio.tenant.id}`, { headers: { authorization: `Bearer ${studio.token}` } })
    assert.equal(own.status, 200)
    const view = tenantViewSchema.parse(own.body)
    assert.equal(view.members.length, 1)
    assert.equal(JSON.stringify(view).includes(studio.token), false)

    const hidden = await call(plane.url, `/v1/tenants/${studio.tenant.id}`, { headers: { authorization: `Bearer ${other}` } })
    assert.equal(hidden.status, 404)
    assert.equal(errorSchema.parse(hidden.body).error.code, "not_found")

    const otherAudit = auditListSchema.parse((await call(plane.url, "/v1/audit", { headers: { authorization: `Bearer ${other}` } })).body)
    assert.equal(otherAudit.records.some((record) => record.action === "catalog.publish"), false)
    const ownAudit = auditListSchema.parse((await call(plane.url, "/v1/audit", { headers: { authorization: `Bearer ${studio.token}` } })).body)
    assert.equal(ownAudit.records.some((record) => record.action === "catalog.publish"), true)

    const badLimit = await call(plane.url, "/v1/audit?limit=0", { headers: { authorization: `Bearer ${studio.token}` } })
    assert.equal(badLimit.status, 400)
    const missing = await call(plane.url, "/v1/audit")
    assert.equal(missing.status, 401)
  })
})

test("tenant create replays the same token and rejects a reused key", async () => {
  await withPlane(async (plane) => {
    const first = await call(
      plane.url,
      "/v1/tenants",
      jsonInit({ kind: "player", name: "Example Player", owner_label: "owner" }, undefined, "tenant-1"),
    )
    const second = await call(
      plane.url,
      "/v1/tenants",
      jsonInit({ kind: "player", name: "Example Player", owner_label: "owner" }, undefined, "tenant-1"),
    )
    const created = createTenantResponseSchema.parse(first.body)
    assert.equal(createTenantResponseSchema.parse(second.body).token, created.token)
    const audit = readFileSync(join(plane.dataDir, "audit.jsonl"), "utf8")
    assert.equal(audit.split("\n").filter((line) => line.includes("tenant.create")).length, 1)

    const conflict = await call(
      plane.url,
      "/v1/tenants",
      jsonInit({ kind: "player", name: "Other Player", owner_label: "owner" }, undefined, "tenant-1"),
    )
    assert.equal(conflict.status, 409)
    assert.equal(errorSchema.parse(conflict.body).error.code, "conflict")
    const again = await call(plane.url, `/v1/tenants/${created.tenant.id}`, { headers: { authorization: `Bearer ${created.token}` } })
    assert.equal(tenantViewSchema.parse(again.body).tenant.name, "Example Player")
  })
})

test("runtime complete calls Fireworks with model auto and leaves the prompt out of the audit", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} })
    return new Response(JSON.stringify({ model: "glm-test", choices: [{ message: { content: "ready" } }] }), { status: 200 })
  }

  await withPlane(
    async (plane) => {
      const token = await owner(plane, "player", "Example Player")
      const response = await call(plane.url, "/v1/runtime/complete", jsonInit({ purpose: "ping", input: PROMPT }, token))
      assert.equal(response.status, 200)
      const body = runtimeResponseSchema.parse(response.body)
      assert.equal(body.text, "ready")
      assert.equal(body.response_model, "glm-test")
      assert.equal(calls.length, 1)
      const call0 = calls[0]
      assert.ok(call0)
      assert.equal(call0.url, "https://api.fireworks.ai/inference/v1/chat/completions")
      assert.equal(typeof call0.init.body, "string")
      const sent: unknown = JSON.parse(String(call0.init.body))
      assert.ok(isRecord(sent))
      assert.equal(sent.model, "auto")
      const headers = call0.init.headers
      assert.ok(isRecord(headers))
      assert.equal(headers.authorization, `Bearer ${API_KEY}`)

      const stored = `${readFileSync(join(plane.dataDir, "audit.jsonl"), "utf8")}\n${readFileSync(join(plane.dataDir, "state.json"), "utf8")}`
      assert.equal(stored.includes(PROMPT), false)
      assert.equal(stored.includes(API_KEY), false)
      assert.equal(response.text.includes(API_KEY), false)
    },
    { env: { FIREWORKS_NEXUS_API_KEY: API_KEY }, fetchImpl },
  )
})

test("runtime complete fails closed when the key is missing or the caller picks a model", async () => {
  let called = false
  const fetchImpl: typeof fetch = async () => {
    called = true
    return new Response("nope", { status: 500 })
  }
  await withPlane(
    async (plane) => {
      const token = await owner(plane, "player", "Example Player")
      const missing = await call(plane.url, "/v1/runtime/complete", jsonInit({ purpose: "ping", input: "hello" }, token))
      assert.equal(missing.status, 503)
      assert.equal(errorSchema.parse(missing.body).error.code, "nexus_unavailable")
      assert.equal(called, false)

      const extra = await call(
        plane.url,
        "/v1/runtime/complete",
        jsonInit({ purpose: "ping", input: "hello", model: "auto" }, token),
      )
      assert.equal(extra.status, 400)
      assert.equal(errorSchema.parse(extra.body).error.code, "invalid")
      assert.equal(called, false)
    },
    { env: {}, fetchImpl },
  )
})

test("runtime complete strips the api key from an echoed completion", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(JSON.stringify({ model: API_KEY, choices: [{ message: { content: `ready ${API_KEY}` } }] }), { status: 200 })
  await withPlane(
    async (plane) => {
      const token = await owner(plane, "player", "Example Player")
      const response = await call(plane.url, "/v1/runtime/complete", jsonInit({ purpose: "ping", input: PROMPT }, token, "echo-1"))
      const body = runtimeResponseSchema.parse(response.body)
      assert.equal(body.text.includes(API_KEY), false)
      assert.equal(body.response_model.includes(API_KEY), false)
      assert.equal(body.text.includes("[redacted]"), true)
      const stored = `${readFileSync(join(plane.dataDir, "audit.jsonl"), "utf8")}\n${readFileSync(join(plane.dataDir, "state.json"), "utf8")}`
      assert.equal(stored.includes(API_KEY), false)
      assert.equal(stored.includes(PROMPT), false)
    },
    { env: { FIREWORKS_NEXUS_API_KEY: API_KEY }, fetchImpl },
  )
})

test("an upstream failure does not leak the upstream body", async () => {
  const fetchImpl: typeof fetch = async () => new Response("upstream-secret-phrase", { status: 500 })
  await withPlane(
    async (plane) => {
      const token = await owner(plane, "player", "Example Player")
      const response = await call(plane.url, "/v1/runtime/complete", jsonInit({ purpose: "catalog_note", input: "hello" }, token))
      assert.equal(response.status, 503)
      assert.equal(response.text.includes("upstream-secret-phrase"), false)
      assert.equal(errorSchema.parse(response.body).error.code, "nexus_unavailable")
    },
    { env: { FIREWORKS_NEXUS_API_KEY: API_KEY }, fetchImpl },
  )
})

test("a repeated runtime key does not call Fireworks twice", async () => {
  let called = 0
  const fetchImpl: typeof fetch = async () => {
    called += 1
    return new Response(JSON.stringify({ model: "glm-test", choices: [{ message: { content: "ready" } }] }), { status: 200 })
  }
  await withPlane(
    async (plane) => {
      const token = await owner(plane, "player", "Example Player")
      const init = jsonInit({ purpose: "ping", input: "hello" }, token, "run-1")
      const first = runtimeResponseSchema.parse((await call(plane.url, "/v1/runtime/complete", init)).body)
      const second = runtimeResponseSchema.parse((await call(plane.url, "/v1/runtime/complete", init)).body)
      assert.equal(second.text, first.text)
      assert.equal(called, 1)
      const audit = readFileSync(join(plane.dataDir, "audit.jsonl"), "utf8")
      assert.equal(audit.split("\n").filter((line) => line.includes("runtime.complete")).length, 1)
    },
    { env: { FIREWORKS_NEXUS_API_KEY: API_KEY }, fetchImpl },
  )
})
