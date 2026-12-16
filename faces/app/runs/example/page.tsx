import { TimingView } from "@/components/timing-view.tsx"
import { EXAMPLE_ROWS } from "@/lib/timing.ts"

export default function ExampleTimingPage() {
  return <TimingView title="Ask to joinable" rows={EXAMPLE_ROWS} example />
}
