import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { createTenantResponseSchema, runtimeResponseSchema } from "@slipworks/contracts"
import { startControlPlane } from "../src/server.ts"

const apiKey = process.env.FIREWORKS_NEXUS_API_KEY ?? ""
const enabled = process.env.SLIPWORKS_RECORD_NEXUS === "1" && apiKey.length > 0

test("records one Fireworks Nexus completion through the control plane", { skip: !enabled, timeout: 30_000 }, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "slipworks-live-"))
  const plane = await startControlPlane({ dataDir, port: 0, env: process.env })
  try {
    const created = await fetch(`${plane.url}/v1/tenants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "player", name: "Example Player", owner_label: "owner" }),
    })
    const tenant = createTenantResponseSchema.parse(await created.json())
    const response = await fetch(`${plane.url}/v1/runtime/complete`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${tenant.token}`,
      },
      body: JSON.stringify({ purpose: "ping", input: "Reply with the single word ready." }),
    })
    assert.equal(response.status, 200)
    const body = runtimeResponseSchema.parse(await response.json())
    const text = body.text.length > 200 ? body.text.slice(0, 200) : body.text
    const proof = {
      endpoint: "https://api.fireworks.ai/inference/v1/chat/completions",
      request_model: "auto",
      http_status: 200,
      response_model: body.response_model.split(apiKey).join("[redacted]"),
      text: text.split(apiKey).join("[redacted]"),
      latency_ms: body.latency_ms,
      prompt_stored: false,
      recorded_at: new Date().toISOString(),
    }
    const serialized = `${JSON.stringify(proof, null, 2)}\n`
    assert.equal(serialized.includes(apiKey), false)
    const proofDir = new URL("../proof/", import.meta.url)
    mkdirSync(proofDir, { recursive: true })
    writeFileSync(new URL("nexus-call.json", proofDir), serialized)
  } finally {
    await plane.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})
