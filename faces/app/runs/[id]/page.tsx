import { mintRequestId } from "@slipworks/contracts"
import { notFound } from "next/navigation"
import { TimingView } from "@/components/timing-view.tsx"
import { readToken } from "@/lib/session.ts"
import { getPlane } from "@/lib/singleton.ts"
import { rowsFromRun } from "@/lib/timing.ts"
import { getRun } from "@/lib/turn.ts"

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const token = await readToken()
  if (!token) notFound()
  const run = getRun(getPlane(), token, id)
  if (!run) notFound()
  let steps: { name: string; duration_ms: number | null }[] = []
  if (run.bookingId) {
    try {
      const booking = getPlane().getBooking(token, run.bookingId, mintRequestId())
      if ("server_id" in booking && booking.server_id) {
        const server = getPlane().getServer(token, booking.server_id)
        steps = server.steps.map((step) => ({ name: step.name, duration_ms: step.duration_ms }))
      }
    } catch {
      steps = []
    }
  }
  const mark = (name: string) => run.marks.find((item) => item.name === name) ?? null
  const rows = rowsFromRun({
    firstTokenMs: mark("first_token")?.duration_ms ?? null,
    tools: run.tools.map((tool) => ({ name: tool.name, duration_ms: tool.duration_ms })),
    quoteMs: mark("quote_shown")?.duration_ms ?? null,
    holdMs: mark("hold_placed")?.duration_ms ?? null,
    payMs: mark("payment_confirmed")?.duration_ms ?? null,
    reviewMs: null,
    payWaitMs: null,
    steps,
  })
  const live = run.nexus?.live === true
  return (
    <TimingView
      title={run.code ? `Run ${run.code}` : "This run"}
      rows={rows}
      example={!live}
      liveNote={live ? `Response model ${run.nexus?.response_model ?? ""}` : "Nexus answered from the local stand-in. The bars are the measured calls."}
    />
  )
}
