export type TimingSource = "model" | "tool" | "api" | "infra" | "user"

export type TimingRow = {
  name: string
  source: TimingSource
  seconds: number
}

export const EXAMPLE_ROWS: TimingRow[] = [
  { name: "First token", source: "model", seconds: 0.42 },
  { name: "Plan parsed", source: "model", seconds: 0.68 },
  { name: "check_capacity", source: "tool", seconds: 0.31 },
  { name: "price_quote", source: "tool", seconds: 0.18 },
  { name: "Quote streamed", source: "api", seconds: 1.01 },
  { name: "You review", source: "user", seconds: 7.2 },
  { name: "Hold placed", source: "api", seconds: 0.25 },
  { name: "You pay", source: "user", seconds: 50.95 },
  { name: "Payment confirmed", source: "api", seconds: 1.4 },
  { name: "Reserve berth", source: "infra", seconds: 0.7 },
  { name: "Pull image", source: "infra", seconds: 16.5 },
  { name: "Write world", source: "infra", seconds: 0.6 },
  { name: "Start process", source: "infra", seconds: 18.7 },
  { name: "Health check", source: "infra", seconds: 6.8 },
  { name: "Open join", source: "infra", seconds: 1.3 },
]

export function timingTotals(rows: TimingRow[]): { total: number; system: number; user: number } {
  const total = rows.reduce((sum, row) => sum + row.seconds, 0)
  const user = rows.filter((row) => row.source === "user").reduce((sum, row) => sum + row.seconds, 0)
  return { total, system: total - user, user }
}

const STEP_LABELS: Record<string, string> = {
  reserve_berth: "Reserve berth",
  pull_image: "Pull image",
  write_world: "Write world",
  start_process: "Start process",
  health_check: "Health check",
  open_join: "Open join",
}

export function rowsFromRun(input: {
  firstTokenMs: number | null
  tools: { name: string; duration_ms: number }[]
  quoteMs: number | null
  holdMs: number | null
  payMs: number | null
  reviewMs: number | null
  payWaitMs: number | null
  steps: { name: string; duration_ms: number | null }[]
}): TimingRow[] {
  const rows: TimingRow[] = []
  if (input.firstTokenMs !== null) rows.push({ name: "First token", source: "model", seconds: input.firstTokenMs / 1000 })
  for (const tool of input.tools) {
    rows.push({ name: tool.name, source: "tool", seconds: tool.duration_ms / 1000 })
  }
  if (input.quoteMs !== null) rows.push({ name: "Quote streamed", source: "api", seconds: input.quoteMs / 1000 })
  if (input.reviewMs !== null) rows.push({ name: "You review", source: "user", seconds: input.reviewMs / 1000 })
  if (input.holdMs !== null) rows.push({ name: "Hold placed", source: "api", seconds: input.holdMs / 1000 })
  if (input.payWaitMs !== null) rows.push({ name: "You pay", source: "user", seconds: input.payWaitMs / 1000 })
  if (input.payMs !== null) rows.push({ name: "Payment confirmed", source: "api", seconds: input.payMs / 1000 })
  for (const step of input.steps) {
    if (step.duration_ms === null) continue
    rows.push({ name: STEP_LABELS[step.name] ?? step.name, source: "infra", seconds: step.duration_ms / 1000 })
  }
  return rows
}
