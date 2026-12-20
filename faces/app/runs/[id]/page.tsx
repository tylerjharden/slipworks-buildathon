import { notFound } from "next/navigation"
import { TimingView } from "@/components/timing-view.tsx"
import { getLiveRun } from "@/lib/live.ts"
import { rowsFromRun } from "@/lib/timing.ts"

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const run = getLiveRun(id)
  if (!run) notFound()
  const quote = run.marks.find((item) => item.name === "quote_shown")?.duration_ms ?? null
  const rows = rowsFromRun({
    firstTokenMs: null,
    tools: run.tools.map((tool) => ({ name: tool.name, duration_ms: tool.duration_ms })),
    quoteMs: quote,
    holdMs: null,
    payMs: null,
    reviewMs: null,
    payWaitMs: null,
    steps: [],
  })
  const live = run.nexus?.live === true
  return (
    <TimingView
      title={run.code ? `Run ${run.code}` : "This run"}
      rows={rows}
      example={false}
      liveNote={live ? "Fireworks Nexus read the window. The bar is the quote round trip." : "Fireworks Nexus did not run. The bar is the quote round trip."}
    />
  )
}
