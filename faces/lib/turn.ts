import { mintRequestId, mintRunId, type RequestId } from "@slipworks/contracts"
import { applyUtterance, composeReply, type AskPlan } from "./ask.ts"
import { PlaneError } from "./errors.ts"
import { shortCode } from "./format.ts"
import { sellableStub } from "./catalog.ts"
import { NexusError, type NexusResult } from "./nexus.ts"
import type { Plane } from "./plane.ts"

export type ToolRow = {
  name: "check_capacity" | "price_quote"
  summary: string
  duration_ms: number
  state: "done" | "error"
}

export type RunMark = {
  name: "ask_submitted" | "first_token" | "quote_shown" | "hold_placed" | "payment_confirmed" | "joinable"
  source: "model" | "tool" | "api" | "infra" | "user"
  at: string
  duration_ms: number | null
}

export type RunRecord = {
  id: string
  tenantId: string
  code: string
  bookingId: string | null
  plan: AskPlan | null
  marks: RunMark[]
  tools: ToolRow[]
  nexus: NexusResult | null
  notice: string | null
}

export type TurnView = {
  run_id: string
  code: string
  reply: string
  nexus: NexusResult
  tools: ToolRow[]
  plan: AskPlan | null
  booking_id: string | null
  notice: string | null
}

const runs = new WeakMap<Plane, Map<string, RunRecord>>()

function store(plane: Plane): Map<string, RunRecord> {
  const found = runs.get(plane)
  if (found) return found
  const created = new Map<string, RunRecord>()
  runs.set(plane, created)
  return created
}

export function openRun(plane: Plane, token: string): RunRecord {
  const tenantId = plane.who(token).tenantId
  const id = mintRunId()
  const run: RunRecord = {
    id,
    tenantId,
    code: shortCode(id),
    bookingId: null,
    plan: null,
    marks: [],
    tools: [],
    nexus: null,
    notice: null,
  }
  store(plane).set(id, run)
  return run
}

function readTenantId(plane: Plane, token: string): string {
  return plane.who(token).tenantId
}

export function getRun(plane: Plane, token: string, runId: string): RunRecord | null {
  const run = store(plane).get(runId)
  if (!run) return null
  const tenant = readTenantId(plane, token)
  if (run.tenantId !== tenant) return null
  return run
}

export function runsFor(plane: Plane, token: string): RunRecord[] {
  const tenant = readTenantId(plane, token)
  return [...store(plane).values()].filter((run) => run.tenantId === tenant)
}

export async function runTurn(
  plane: Plane,
  token: string,
  input: { text: string; inputMode: "text" | "voice"; runId?: string | null },
  requestId: RequestId,
  complete: (text: string) => Promise<NexusResult>,
): Promise<TurnView> {
  const text = input.text.trim()
  if (text.length < 1 || text.length > 2_000) {
    throw new PlaneError(400, "invalid", "ask body is invalid")
  }
  const existing = input.runId ? getRun(plane, token, input.runId) : null
  const run = existing ?? openRun(plane, token)
  const started = Date.now()
  const result = applyUtterance(text, new Date(), run.plan)
  const prompt = conciergePrompt(text, result.ok ? result.plan : null)
  let nexus: NexusResult
  let modelFailed = false
  try {
    nexus = await complete(prompt)
  } catch (error) {
    if (!(error instanceof NexusError)) throw error
    modelFailed = true
    nexus = { text: "", latency_ms: 0, response_model: "unavailable", live: false }
  }
  const tools: ToolRow[] = []
  const capacityStarted = performance.now()
  const stub = sellableStub(plane.catalog())
  tools.push({
    name: "check_capacity",
    summary: stub ? "Pool A · 1 berth free" : "No berth free",
    duration_ms: Math.max(0, Math.round(performance.now() - capacityStarted)),
    state: stub ? "done" : "error",
  })

  const bookingHeld =
    run.bookingId !== null &&
    ["held", "booting", "joinable", "captured", "boot_failed"].includes(safeStatus(plane, token, run.bookingId))

  let notice: string | null = modelFailed ? "Fireworks Nexus did not answer. The quote still uses the yard parser." : null
  let bookingId = run.bookingId
  if (bookingHeld) {
    notice = "The berth is held. Release it on the booking page to change the plan."
  } else if (result.ok && stub) {
    const ask = plane.createAsk(token, { text, input_mode: input.inputMode }, requestId)
    const quoteStarted = performance.now()
    const booking = plane.createQuote(
      token,
      { ask_id: ask.id, players: result.plan.players, start_at: result.plan.startAt, end_at: result.plan.endAt },
      requestId,
      run.code,
    )
    tools.push({
      name: "price_quote",
      summary: `Stub · ${result.plan.players} players · ${result.plan.hours} h`,
      duration_ms: Math.max(0, Math.round(performance.now() - quoteStarted)),
      state: "done",
    })
    bookingId = booking.id
    if (!run.code) run.code = plane.meta(token, booking.id).code
  } else if (!result.ok) {
    plane.createAsk(token, { text, input_mode: input.inputMode }, requestId)
    notice = result.message
  }

  const reply = nexus.live && nexus.text.trim().length > 0 ? nexus.text.trim() : composeReply(result)
  const askedAt = new Date(started).toISOString()
  run.plan = result.ok ? result.plan : run.plan
  run.bookingId = bookingId
  run.nexus = nexus
  run.tools = tools
  run.notice = notice
  const kept = run.marks.filter(
    (mark) => mark.name === "hold_placed" || mark.name === "payment_confirmed" || mark.name === "joinable",
  )
  run.marks = [
    { name: "ask_submitted", source: "user", at: askedAt, duration_ms: null },
    { name: "first_token", source: "model", at: new Date().toISOString(), duration_ms: nexus.latency_ms },
    {
      name: "quote_shown",
      source: "api",
      at: new Date().toISOString(),
      duration_ms: Math.max(0, Date.now() - started),
    },
    ...kept,
  ]
  store(plane).set(run.id, run)
  return {
    run_id: run.id,
    code: run.code,
    reply,
    nexus,
    tools,
    plan: run.plan,
    booking_id: bookingId,
    notice,
  }
}

function safeStatus(plane: Plane, token: string, bookingId: string): string {
  try {
    return plane.getBooking(token, bookingId, mintRequestId()).status
  } catch {
    return "missing"
  }
}

function conciergePrompt(text: string, plan: AskPlan | null): string {
  const planLine = plan ? `Parsed plan: ${plan.players} players, ${plan.label}, game Stub.` : "No plan parsed."
  return `You are the Slipworks yard concierge. Only Stub can be booked. Reply in one or two sentences. Player said: ${text}. ${planLine}`
}

export function stampRun(
  plane: Plane,
  token: string,
  bookingId: string,
  name: "hold_placed" | "payment_confirmed" | "joinable",
  durationMs: number,
): void {
  const tenant = readTenantId(plane, token)
  const run = [...store(plane).values()].find((item) => item.tenantId === tenant && item.bookingId === bookingId)
  if (!run) return
  const next = run.marks.filter((mark) => mark.name !== name)
  next.push({
    name,
    source: name === "joinable" ? "infra" : "api",
    at: new Date().toISOString(),
    duration_ms: Math.max(0, durationMs),
  })
  run.marks = next
}

export function replaceMark(plane: Plane, token: string, runId: string, mark: RunMark): RunRecord | null {
  const run = getRun(plane, token, runId)
  if (!run) return null
  if (mark.duration_ms !== null && (mark.duration_ms < 0 || mark.duration_ms > 30 * 60 * 1000)) return run
  run.marks = [...run.marks.filter((item) => item.name !== mark.name), mark]
  return run
}
