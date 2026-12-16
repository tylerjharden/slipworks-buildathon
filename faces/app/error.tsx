"use client"

export default function YardError({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <div className="page narrow">
      <p className="label brass">Yard</p>
      <h1 className="h2" style={{ marginTop: 8 }}>
        Something stopped the page
      </h1>
      <p className="muted" style={{ marginTop: 12 }}>
        {error.message || "Try the page again."}
      </p>
      <button className="btn pri" style={{ marginTop: 16 }} type="button" onClick={() => reset()}>
        Try again
      </button>
    </div>
  )
}
