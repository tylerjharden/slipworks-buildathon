"use client"

import { useState } from "react"
import { formatSeconds } from "@/lib/format.ts"
import { timingTotals, type TimingRow } from "@/lib/timing.ts"

export function TimingView({
  title,
  rows,
  example,
  liveNote,
}: {
  title: string
  rows: TimingRow[]
  example: boolean
  liveNote?: string | null
}) {
  const [systemOnly, setSystemOnly] = useState(false)
  const shown = systemOnly ? rows.filter((row) => row.source !== "user") : rows
  const totals = timingTotals(shown)
  const scale = Math.max(...shown.map((row) => row.seconds), 0.01)

  return (
    <div className="page">
      <div className="row between" style={{ marginBottom: 16, gap: 12, flexWrap: "wrap" }}>
        <div>
          <p className="label brass">Timing</p>
          <h1 className="h2" style={{ marginTop: 8 }}>
            {title}
          </h1>
        </div>
        {example ? <span className="fixture">Example values</span> : null}
      </div>
      {liveNote ? <p className="muted" style={{ marginBottom: 12 }}>{liveNote}</p> : null}
      <div className="row gap12" style={{ marginBottom: 16 }}>
        <button className={systemOnly ? "btn out sm" : "btn pri sm"} type="button" onClick={() => setSystemOnly(false)}>
          All
        </button>
        <button className={systemOnly ? "btn pri sm" : "btn out sm"} type="button" onClick={() => setSystemOnly(true)}>
          System only
        </button>
      </div>
      <div className="card plate pad" style={{ display: "grid", gap: 10 }}>
        {shown.map((row) => (
          <div className="fall" key={`${row.name}-${row.source}`}>
            <span>{row.name}</span>
            <div className="track" aria-hidden="true">
              <div className={`fill ${row.source}`} style={{ width: `${(row.seconds / scale) * 100}%` }} />
            </div>
            <span className="mono tnum">{row.seconds.toFixed(2)} s</span>
          </div>
        ))}
      </div>
      <dl className="dl" style={{ marginTop: 16, maxWidth: 360 }}>
        <dt>Total</dt>
        <dd>{formatSeconds(totals.total * 1000)}</dd>
        <dt>System</dt>
        <dd>{formatSeconds(totals.system * 1000)}</dd>
        <dt>You</dt>
        <dd>{systemOnly ? "hidden" : formatSeconds(totals.user * 1000)}</dd>
      </dl>
    </div>
  )
}
