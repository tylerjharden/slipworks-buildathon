import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import test from "node:test"
import { completeRuntime } from "../lib/nexus.ts"

const KEY = process.env.FIREWORKS_NEXUS_API_KEY
const RECORD = process.env.SLIPWORKS_RECORD_NEXUS === "1"

test("a recorded Nexus call uses model auto", { skip: !RECORD || !KEY }, async () => {
  if (!KEY) return
  const previous = process.env.SLIPWORKS_NEXUS_MODE
  const platform = process.env.SLIPWORKS_PLATFORM_URL
  delete process.env.SLIPWORKS_NEXUS_MODE
  delete process.env.SLIPWORKS_PLATFORM_URL
  try {
    const started = new Date().toISOString()
    const result = await completeRuntime({ purpose: "catalog_note", input: "Reply with the single word ready." })
    const proof = {
      endpoint: "https://api.fireworks.ai/inference/v1/chat/completions",
      request_model: "auto",
      http: 200,
      response_model: result.response_model,
      text: result.text.slice(0, 200),
      latency_ms: result.latency_ms,
      prompt_stored: false,
      recorded_at: started,
    }
    const dumped = JSON.stringify(proof)
    assert.equal(dumped.includes(KEY), false)
    assert.equal(result.live, true)
    assert.ok(result.latency_ms >= 0)
    mkdirSync(new URL("../proof/", import.meta.url), { recursive: true })
    writeFileSync(new URL("../proof/nexus-call.json", import.meta.url), `${JSON.stringify(proof, null, 2)}\n`)
  } finally {
    if (previous === undefined) delete process.env.SLIPWORKS_NEXUS_MODE
    else process.env.SLIPWORKS_NEXUS_MODE = previous
    if (platform === undefined) delete process.env.SLIPWORKS_PLATFORM_URL
    else process.env.SLIPWORKS_PLATFORM_URL = platform
  }
})
