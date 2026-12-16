import assert from "node:assert/strict"
import test from "node:test"
import { applyUtterance, composeReply, parseAsk } from "../lib/ask.ts"
import { hourlyCents, quoteCents } from "../lib/catalog.ts"

const NOW = new Date("2026-12-16T15:14:00.000Z")

test("tonight, a solo hour, and Saturday afternoon parse to fixed windows", () => {
  const tonight = parseAsk("6 friends, tonight", NOW)
  assert.equal(tonight.ok, true)
  if (!tonight.ok) return
  assert.equal(tonight.plan.players, 6)
  assert.equal(tonight.plan.hours, 4)
  assert.equal(tonight.plan.startAt, "2026-12-17T01:00:00.000Z")
  assert.equal(tonight.plan.endAt, "2026-12-17T05:00:00.000Z")
  assert.equal(tonight.plan.label, "Tonight · 20:00 to 24:00 ET")
  assert.equal(
    composeReply(tonight),
    "Six players, tonight. Stub is the one game I can book right now, so I priced that. I set it for 20:00 to 24:00 ET.",
  )

  const solo = parseAsk("Just me, test a world", NOW)
  assert.equal(solo.ok, true)
  if (!solo.ok) return
  assert.equal(solo.plan.players, 1)
  assert.equal(solo.plan.hours, 1)
  assert.equal(solo.plan.startAt, "2026-12-16T16:00:00.000Z")
  assert.equal(solo.plan.endAt, "2026-12-16T17:00:00.000Z")

  const saturday = parseAsk("4 players, Saturday afternoon", NOW)
  assert.equal(saturday.ok, true)
  if (!saturday.ok) return
  assert.equal(saturday.plan.players, 4)
  assert.equal(saturday.plan.startAt, "2026-12-19T19:00:00.000Z")
  assert.equal(saturday.plan.endAt, "2026-12-19T23:00:00.000Z")
  assert.match(saturday.plan.label, /^Saturday · 14:00 to 18:00 ET$/)
})

test("revisions keep the plan and a crowd over 8 is refused", () => {
  const first = parseAsk("6 friends, tonight", NOW)
  assert.equal(first.ok, true)
  if (!first.ok) return
  const later = applyUtterance("Start at 21:00", NOW, first.plan)
  assert.equal(later.ok, true)
  if (!later.ok) return
  assert.equal(later.plan.players, 6)
  assert.equal(later.plan.hours, 4)
  assert.equal(later.plan.startAt, "2026-12-17T02:00:00.000Z")
  assert.equal(later.plan.endAt, "2026-12-17T06:00:00.000Z")
  const longer = applyUtterance("Make it 6 hours", NOW, later.plan)
  assert.equal(longer.ok, true)
  if (!longer.ok) return
  assert.equal(longer.plan.hours, 6)
  assert.equal(longer.plan.startAt, "2026-12-17T02:00:00.000Z")
  const locked = applyUtterance("Add a password", NOW, longer.plan)
  assert.equal(locked.ok, true)
  if (!locked.ok) return
  assert.equal(locked.plan.password, true)
  assert.equal(locked.plan.hours, 6)
  const crowd = parseAsk("20 friends, tonight", NOW)
  assert.equal(crowd.ok, false)
  if (crowd.ok) return
  assert.match(crowd.message, /8 players/)
  const missing = parseAsk("tonight", NOW)
  assert.equal(missing.ok, false)
})

test("the yard price is a four hour reference at 60 cents an hour", () => {
  assert.equal(hourlyCents(240), 60)
  assert.equal(quoteCents(240, 4), 240)
  assert.equal(quoteCents(240, 6), 360)
  assert.equal(quoteCents(240, 1), 60)
})
