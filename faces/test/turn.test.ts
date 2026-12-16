import assert from "node:assert/strict"
import test from "node:test"
import { mintRequestId } from "@slipworks/contracts"
import { createPlane } from "../lib/plane.ts"
import { runTurn } from "../lib/turn.ts"
import type { NexusResult } from "../lib/nexus.ts"

const NOW = new Date("2026-12-16T15:14:00.000Z")

test("a mock concierge turn quotes Stub and hides the prompt echo", async () => {
  let clock = NOW.getTime()
  const plane = createPlane({ now: () => new Date(clock), stepMs: 1000 })
  const { token } = plane.createTenant({ kind: "player", name: "You", owner_label: "You" }, mintRequestId())
  const seen: string[] = []
  const turn = await runTurn(plane, token, { text: "6 friends, tonight", inputMode: "text" }, mintRequestId(), async (input) => {
    seen.push(input)
    clock += 5
    const result: NexusResult = { text: input, latency_ms: 5, response_model: "mock", live: false }
    return result
  })
  assert.equal(seen.length, 1)
  assert.equal(seen[0]?.includes("6 friends, tonight"), true)
  assert.match(turn.reply, /Six players, tonight/)
  assert.equal(turn.reply.includes("You are the Slipworks"), false)
  assert.equal(turn.tools.some((tool) => tool.name === "price_quote"), true)
  assert.ok(turn.booking_id)
  const booking = plane.getBooking(token, turn.booking_id ?? "", mintRequestId())
  assert.equal(booking.status, "quoted")
  if (booking.status !== "quoted") return
  assert.equal(booking.quote.price_cents, 240)
  assert.equal(turn.nexus.live, false)
})

test("a live concierge reply is the model text", async () => {
  const plane = createPlane({ now: () => NOW, stepMs: 1000 })
  const { token } = plane.createTenant({ kind: "player", name: "You", owner_label: "You" }, mintRequestId())
  const turn = await runTurn(plane, token, { text: "6 friends, tonight", inputMode: "text" }, mintRequestId(), async () => ({
    text: "Stub is ready for six tonight.",
    latency_ms: 80,
    response_model: "router-test",
    live: true,
  }))
  assert.equal(turn.reply, "Stub is ready for six tonight.")
  assert.equal(turn.nexus.latency_ms, 80)
})
