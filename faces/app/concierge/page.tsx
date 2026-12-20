import { Suspense } from "react"
import { Concierge } from "@/components/concierge.tsx"

export default function ConciergePage() {
  return (
    <Suspense fallback={<p className="page muted">Opening the concierge.</p>}>
      <Concierge />
    </Suspense>
  )
}
