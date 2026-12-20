const ZONE = "America/New_York"

export function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}

export function formatSeconds(ms: number): string {
  const sign = ms < 0 ? 0 : ms
  if (sign < 100) return `${Math.round(sign)} ms`
  if (sign < 10_000) return `${(sign / 1000).toFixed(2)} s`
  if (sign < 60_000) return `${(sign / 1000).toFixed(1)} s`
  const minutes = Math.floor(sign / 60_000)
  const seconds = Math.round((sign % 60_000) / 1000)
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`
}

export function formatClock(ms: number): string {
  const sign = Math.max(0, ms)
  const total = Math.floor(sign / 1000)
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
}

type Parts = { year: number; month: number; day: number; hour: number; minute: number; weekday: string }

function part(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((item) => item.type === type)?.value ?? ""
}

export function etParts(instant: Date): Parts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: ZONE,
    hourCycle: "h23",
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(instant)
  let hour = Number(part(parts, "hour"))
  if (hour === 24) hour = 0
  return {
    year: Number(part(parts, "year")),
    month: Number(part(parts, "month")),
    day: Number(part(parts, "day")),
    hour,
    minute: Number(part(parts, "minute")),
    weekday: part(parts, "weekday"),
  }
}

function zoneOffsetMs(instant: Date): number {
  const parts = etParts(instant)
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0)
  return asUtc - instant.getTime()
}

export function wallTimeToUtc(year: number, month: number, day: number, hour: number, minute: number): Date {
  const guess = new Date(Date.UTC(year, month - 1, day, hour, minute, 0))
  const first = zoneOffsetMs(guess)
  const utc = new Date(guess.getTime() - first)
  const second = zoneOffsetMs(utc)
  if (second === first) return utc
  return new Date(guess.getTime() - second)
}

export function toInstant(date: Date): string {
  return date.toISOString()
}

export function formatEtTime(instant: string): string {
  const parts = etParts(new Date(instant))
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`
}

export function formatEtClock(instant: string): string {
  return `${formatEtTime(instant)} ET`
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const

export function addDays(year: number, month: number, day: number, days: number): { year: number; month: number; day: number } {
  const date = new Date(Date.UTC(year, month - 1, day + days))
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() }
}

export function weekdayIndex(weekday: string): number {
  const index = WEEKDAYS.indexOf(weekday as (typeof WEEKDAYS)[number])
  return index < 0 ? 0 : index
}

export function windowLabel(start: string, end: string, now: Date): string {
  const startParts = etParts(new Date(start))
  const nowParts = etParts(now)
  const sameDay = startParts.year === nowParts.year && startParts.month === nowParts.month && startParts.day === nowParts.day
  const tomorrow = addDays(nowParts.year, nowParts.month, nowParts.day, 1)
  const isTomorrow =
    startParts.year === tomorrow.year && startParts.month === tomorrow.month && startParts.day === tomorrow.day
  let day = startParts.weekday
  if (sameDay && startParts.hour >= 17) day = "Tonight"
  else if (sameDay) day = "Today"
  else if (isTomorrow && startParts.hour >= 17) day = "Tonight"
  else if (startParts.weekday === "Sat") day = "Saturday"
  const endParts = etParts(new Date(end))
  const endClock = endParts.hour === 0 && endParts.minute === 0 ? "24:00" : formatEtTime(end)
  return `${day} · ${formatEtTime(start)} to ${endClock} ET`
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

export function shortCode(id: string): string {
  const hex = id.slice(id.indexOf("_") + 1, id.indexOf("_") + 9)
  let n = Number.parseInt(hex, 16)
  if (!Number.isFinite(n)) n = 0
  let out = ""
  for (let i = 0; i < 4; i += 1) {
    out += CODE_ALPHABET[n % CODE_ALPHABET.length] ?? "A"
    n = Math.floor(n / CODE_ALPHABET.length)
  }
  return out
}

export function playerWord(count: number): string {
  const words = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"]
  return words[count] ?? String(count)
}
