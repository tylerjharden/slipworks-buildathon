import { TimingView } from "@/components/timing-view.tsx"
import { EXAMPLE_ROWS } from "@/lib/timing.ts"

export default function ExampleTimingPage() {
  return (
    <TimingView
      title="Layout sample"
      rows={EXAMPLE_ROWS}
      example
      liveNote="These bars are a layout sample. A live run shows the measured quote round trip."
    />
  )
}
