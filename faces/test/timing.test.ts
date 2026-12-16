import assert from "node:assert/strict"
import test from "node:test"
import { formatSeconds } from "../lib/format.ts"
import { EXAMPLE_ROWS, rowsFromRun, timingTotals } from "../lib/timing.ts"

test("short timings stay in milliseconds and the example minute stays one decimal", () => {
  assert.equal(formatSeconds(1), "1 ms")
  assert.equal(formatSeconds(420), "0.42 s")
  assert.equal(formatSeconds(48_850), "48.9 s")
})

test("the example waterfall adds up to 107 seconds", () => {
  const totals = timingTotals(EXAMPLE_ROWS)
  assert.equal(Number(totals.total.toFixed(2)), 107)
  assert.equal(Number(totals.user.toFixed(2)), 58.15)
  assert.equal(Number(totals.system.toFixed(2)), 48.85)
  const system = timingTotals(EXAMPLE_ROWS.filter((row) => row.source !== "user"))
  assert.equal(system.user, 0)
  assert.equal(Number(system.total.toFixed(2)), 48.85)
})

test("a measured run keeps tool and boot rows in seconds", () => {
  const rows = rowsFromRun({
    firstTokenMs: 420,
    tools: [{ name: "check_capacity", duration_ms: 12 }],
    quoteMs: 30,
    holdMs: null,
    payMs: null,
    reviewMs: null,
    payWaitMs: null,
    steps: [{ name: "reserve_berth", duration_ms: 700 }],
  })
  assert.equal(rows[0]?.seconds, 0.42)
  assert.equal(rows[1]?.name, "check_capacity")
  assert.equal(rows.at(-1)?.name, "Reserve berth")
  assert.equal(rows.at(-1)?.seconds, 0.7)
})
