import { randomUUID } from "node:crypto"
import { bookingSchema, mintRunId } from "@slipworks/contracts"
import { applyUtterance, composeReply, type AskPlan } from "./ask.ts"
import { formatUsd, shortCode } from "./format.ts"
import { authed, marketplaceUrl, readJson } from "./upstream.ts"

export type ToolRow = {
  name: "check_capacity" | "price_quote"
  summary: string
  duration_ms: number
  state: "done" | "error"
}

export type RunMark = {
  name: "ask_submitted" | "quote_shown"
  source: "api" | "user"
  at: string
  duration_ms: number | null
}

export type RunRecord = {
  id: string
  code: string
  bookingId: string | null
  plan: AskPlan | null
  marks: RunMark[]
  tools: ToolRow[]
  nexus: { latency_ms: number; live: boolean; response_model: string } | null
  notice: string | null
}

export type TurnView = {
  run_id: string
  code: string
  reply: string
  nexus: { latency_ms: number; live: boolean; response_model: string }
  tools: ToolRow[]
  plan: AskPlan | null
  booking_id: string | null
  notice: string | null
}

const runs = new Map<string, RunRecord>()
const plans = new Map<string, AskPlan>()

export class YardError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = "YardError"
    this.status = status
  }
}

export function getLiveRun(id: string): RunRecord | null {
  return runs.get(id) ?? null
}

function refused(text: string): string | null {
  if (/\blane-[a-d]\b/i.test(text) || /\b(minecraft|valheim|rust)\b/i.test(text)) {
    return "That berth is not on sale. Stub is the only server you can book."
  }
  return null
}

async function readiness(): Promise<{ stripe_test: boolean; nexus: "yard" | "fireworks" }> {
  try {
    const response = await fetch(new URL("/v1/readiness", marketplaceUrl()), { cache: "no-store" })
    const body: unknown = await readJson(response)
    if (!response.ok || !isRecord(body)) return { stripe_test: false, nexus: "yard" }
    return {
      stripe_test: body.stripe_test === true,
      nexus: body.nexus === "fireworks" ? "fireworks" : "yard",
    }
  } catch {
    return { stripe_test: false, nexus: "yard" }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export async function quoteTurn(token: string, text: string, priorRunId: string | null): Promise<TurnView> {
  const id = mintRunId()
  const prior = priorRunId ? (plans.get(priorRunId) ?? null) : null
  const blocked = refused(text)
  const parsed = blocked ? { ok: false as const, message: blocked } : applyUtterance(text, new Date(), prior)
  const run: RunRecord = {
    id,
    code: shortCode(id),
    bookingId: null,
    plan: parsed.ok ? parsed.plan : null,
    marks: [{ name: "ask_submitted", source: "user", at: new Date().toISOString(), duration_ms: null }],
    tools: [],
    nexus: null,
    notice: null,
  }
  runs.set(id, run)
  if (!parsed.ok) {
    run.notice = parsed.message
    return {
      run_id: id,
      code: run.code,
      reply: parsed.message,
      nexus: { latency_ms: 0, live: false, response_model: "yard" },
      tools: [],
      plan: null,
      booking_id: null,
      notice: parsed.message,
    }
  }
  plans.set(id, parsed.plan)
  const spec = { players: parsed.plan.players, start_at: parsed.plan.startAt, end_at: parsed.plan.endAt }
  const askText = `${text}\n${JSON.stringify(spec)}`
  const started = performance.now()
  const asked = await authed(new URL("/v1/asks", marketplaceUrl()), token, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: askText, input_mode: "text" }),
  })
  const askBody: unknown = await readJson(asked)
  if (!asked.ok || !isRecord(askBody) || typeof askBody.id !== "string") {
    throw new YardError(asked.status, messageOf(askBody) ?? "The ask was not accepted.")
  }
  const quoted = await authed(new URL("/v1/quotes", marketplaceUrl()), token, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ask_id: askBody.id, ...spec }),
  })
  const quoteBody: unknown = await readJson(quoted)
  if (!quoted.ok) throw new YardError(quoted.status, messageOf(quoteBody) ?? "The quote was not accepted.")
  const booking = bookingSchema.parse(quoteBody)
  if (booking.status !== "quoted") throw new YardError(409, "The quote was not accepted.")
  const elapsed = Math.max(0, Math.round(performance.now() - started))
  const mode = await readiness()
  const live = mode.nexus === "fireworks"
  const notice = live ? null : "Fireworks Nexus did not run."
  const price = formatUsd(booking.quote.price_cents)
  const reply = `${composeReply(parsed)} Session price ${price} for this window. The price is the catalog price for Stub. It does not change with the length of the window. ${notice ?? "Fireworks Nexus read the window."}`
  run.bookingId = booking.id
  run.nexus = { latency_ms: elapsed, live, response_model: live ? "auto" : "yard" }
  run.notice = notice
  run.tools = [
    { name: "check_capacity", summary: "Stub is the sellable server.", duration_ms: elapsed, state: "done" },
    { name: "price_quote", summary: `Session price ${price}.`, duration_ms: elapsed, state: "done" },
  ]
  run.marks.push({ name: "quote_shown", source: "api", at: new Date().toISOString(), duration_ms: elapsed })
  return {
    run_id: id,
    code: run.code,
    reply,
    nexus: run.nexus,
    tools: run.tools,
    plan: parsed.plan,
    booking_id: booking.id,
    notice,
  }
}

function messageOf(body: unknown): string | null {
  if (!isRecord(body) || !isRecord(body.error) || typeof body.error.message !== "string") return null
  return body.error.message
}

export function newIdempotencyKey(prefix: string): string {
  return `${prefix}-${randomUUID()}`
}
