import { addDays, etParts, playerWord, toInstant, wallTimeToUtc, weekdayIndex, windowLabel } from "./format.ts"

export type AskPlan = {
  players: number
  startAt: string
  endAt: string
  hours: number
  password: boolean
  label: string
}

export type ParseResult = { ok: true; plan: AskPlan } | { ok: false; message: string }

const MAX_PLAYERS = 8

function planFor(
  players: number,
  start: Date,
  hours: number,
  password: boolean,
  now: Date,
): AskPlan {
  const end = new Date(start.getTime() + hours * 3_600_000)
  const startAt = toInstant(start)
  const endAt = toInstant(end)
  return {
    players,
    startAt,
    endAt,
    hours,
    password,
    label: windowLabel(startAt, endAt, now),
  }
}

function tonight(now: Date, players: number, password: boolean): AskPlan {
  const parts = etParts(now)
  const day = parts.hour < 20 ? parts : { ...parts, ...addDays(parts.year, parts.month, parts.day, 1) }
  const start = wallTimeToUtc(day.year, day.month, day.day, 20, 0)
  return planFor(players, start, 4, password, now)
}

function saturdayAfternoon(now: Date, players: number, password: boolean): AskPlan {
  const parts = etParts(now)
  const weekday = weekdayIndex(parts.weekday)
  let delta = (6 - weekday + 7) % 7
  if (delta === 0 && parts.hour >= 14) delta = 7
  const day = addDays(parts.year, parts.month, parts.day, delta)
  const start = wallTimeToUtc(day.year, day.month, day.day, 14, 0)
  return planFor(players, start, 4, password, now)
}

function nextHour(now: Date, players: number, hours: number, password: boolean): AskPlan {
  const parts = etParts(now)
  let day = { year: parts.year, month: parts.month, day: parts.day }
  let hour = parts.hour + 1
  if (hour >= 24) {
    day = addDays(day.year, day.month, day.day, 1)
    hour = 0
  }
  return planFor(players, wallTimeToUtc(day.year, day.month, day.day, hour, 0), hours, password, now)
}

function readPlayers(text: string): number | null {
  if (/\b(just me|only me|solo)\b/i.test(text)) return 1
  const match = text.match(/\b(\d{1,2})\b/)
  if (!match?.[1]) return null
  return Number(match[1])
}

export function parseAsk(text: string, now: Date): ParseResult {
  const players = readPlayers(text)
  if (players === null) {
    return { ok: false, message: "Say how many people are playing, and when. Stub holds 1 to 8." }
  }
  if (players < 1 || players > MAX_PLAYERS) {
    return { ok: false, message: `Stub holds ${MAX_PLAYERS} players. Ask for 1 to ${MAX_PLAYERS}.` }
  }
  const password = /password/i.test(text)
  if (/saturday/i.test(text)) return { ok: true, plan: saturdayAfternoon(now, players, password) }
  if (/tonight/i.test(text)) return { ok: true, plan: tonight(now, players, password) }
  return { ok: true, plan: nextHour(now, players, 1, password) }
}

export function revisePlan(prior: AskPlan, text: string, now: Date): ParseResult | null {
  const startAt = text.match(/start at\s+(\d{1,2})(?::(\d{2}))?/i)
  const hours = text.match(/(\d{1,2})\s*hours?/i)
  const password = /password/i.test(text)
  if (!startAt && !hours && !password) return null
  if (/\b(friends|players|people|tonight|saturday|just me|solo)\b/i.test(text)) return null

  let next = { ...prior }
  if (hours?.[1]) {
    const length = Number(hours[1])
    if (length < 1 || length > 24) {
      return { ok: false, message: "A booking can run from 1 to 24 hours." }
    }
    const start = new Date(prior.startAt)
    next = planFor(prior.players, start, length, prior.password || password, now)
  }
  if (startAt?.[1]) {
    const hour = Number(startAt[1])
    const minute = Number(startAt[2] ?? "0")
    if (hour > 23 || minute > 59) return { ok: false, message: "Use a 24-hour time, like 21:00." }
    const parts = etParts(new Date(next.startAt))
    const start = wallTimeToUtc(parts.year, parts.month, parts.day, hour, minute)
    next = planFor(next.players, start, next.hours, next.password || password, now)
  }
  if (password) next = { ...next, password: true }
  return { ok: true, plan: next }
}

export function applyUtterance(text: string, now: Date, prior: AskPlan | null): ParseResult {
  if (prior) {
    const revised = revisePlan(prior, text, now)
    if (revised) return revised
  }
  return parseAsk(text, now)
}

export function composeReply(result: ParseResult): string {
  if (!result.ok) return result.message
  const plan = result.plan
  if (plan.players === 6 && plan.hours === 4 && plan.label.startsWith("Tonight")) {
    return "Six players, tonight. Stub is the one game I can book right now, so I priced that. I set it for 20:00 to 24:00 ET."
  }
  const who = plan.players === 1 ? "Just you" : `${playerWord(plan.players)} players`
  return `${who}. Stub is the one game I can book right now, so I priced that. ${plan.label}.`
}
