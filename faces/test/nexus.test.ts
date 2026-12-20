import assert from "node:assert/strict"
import test from "node:test"
import { runtimeRequestSchema, runtimeResponseSchema } from "@slipworks/contracts"
import { completeWithFireworks, nexusRequestBody, redactSecret } from "../lib/nexus.ts"

test("the Nexus request uses model auto and the faces body has no model field", () => {
  const body = nexusRequestBody("Reply with the single word ready.")
  assert.deepEqual(body, {
    model: "auto",
    messages: [{ role: "user", content: "Reply with the single word ready." }],
  })
  const accepted = runtimeRequestSchema.safeParse({ purpose: "catalog_note", input: "Stub for six." })
  assert.equal(accepted.success, true)
  const rejected = runtimeRequestSchema.safeParse({ purpose: "catalog_note", input: "Stub for six.", model: "auto" })
  assert.equal(rejected.success, false)
})

test("a key that echoes back is redacted before the response is parsed", async () => {
  const secret = "fw_test_key_not_real"
  const response = await completeWithFireworks({
    apiKey: secret,
    text: "ping",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          model: `accounts/fireworks/models/echo-${secret}`,
          choices: [{ message: { content: `ready ${secret}` } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  })
  const parsed = runtimeResponseSchema.parse(response)
  const dumped = JSON.stringify(parsed)
  assert.equal(dumped.includes(secret), false)
  assert.match(parsed.text, /\[redacted\]/)
  assert.match(parsed.response_model, /\[redacted\]/)
  assert.equal(redactSecret("leave this", "ab"), "leave this")
})
