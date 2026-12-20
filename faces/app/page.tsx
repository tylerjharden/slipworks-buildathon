import Link from "next/link"
import { AskBox } from "@/components/ask-box.tsx"
import { loadCatalog } from "@/lib/catalog.ts"
import { formatSeconds, formatUsd } from "@/lib/format.ts"
import { readToken } from "@/lib/session.ts"
import { authed, fleetUrl, readJson } from "@/lib/upstream.ts"

export const dynamic = "force-dynamic"

export default async function YardPage() {
  const loaded = await loadCatalog()
  const snapshot = loaded.snapshot
  const token = await readToken()
  let running: number | null = null
  let askMs: number | null = null
  let fleetDown = false
  if (token) {
    try {
      const response = await authed(new URL("/v1/servers", fleetUrl()), token)
      const body: unknown = await readJson(response)
      if (response.ok && isRecord(body) && Array.isArray(body.servers)) {
        const servers = body.servers.filter(isRecord)
        running = servers.filter((server) => server.phase === "joinable" || server.phase === "booting").length
        const ready = [...servers].reverse().find((server) => server.phase === "joinable" && Array.isArray(server.steps))
        if (ready && Array.isArray(ready.steps)) {
          askMs = ready.steps.reduce((sum, step) => sum + (isRecord(step) && typeof step.duration_ms === "number" ? step.duration_ms : 0), 0)
        }
      } else {
        fleetDown = true
      }
    } catch {
      fleetDown = true
    }
  }
  const sellable = snapshot?.entries.filter((entry) => entry.status === "sellable").length ?? 0

  return (
    <>
      <div className="yard">
        <section>
          <div className="label brass" style={{ marginBottom: 14 }}>
            Yard · player rent
          </div>
          <h1 className="hero">It rents the server for you.</h1>
          <p className="muted" style={{ fontSize: 16, marginTop: 16, maxWidth: 600 }}>
            Say who is playing and when. You get a fixed catalog price for that window, a hold, and a free trial that boots Stub here. Nothing is charged on the trial.
          </p>
          <AskBox />
        </section>
        <aside className="card plate" style={{ alignSelf: "start" }}>
          <div className="hd">
            <span className="label">Yard board</span>
            {fleetDown ? <span className="fixture">Not connected</span> : null}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr" }}>
            <div style={{ padding: "18px 20px", borderRight: "1px solid var(--border)", borderBottom: "1px solid var(--border)" }}>
              <div className="label">Sellable now</div>
              <div className="disp tnum" style={{ fontSize: 40, lineHeight: 1.1 }}>
                {sellable}
              </div>
              <div className="muted" style={{ fontSize: 12 }}>
                Stub
              </div>
            </div>
            <div style={{ padding: "18px 20px", borderBottom: "1px solid var(--border)" }}>
              <div className="label">Running</div>
              <div className="disp tnum" style={{ fontSize: 40, lineHeight: 1.1 }}>
                {running ?? "none"}
              </div>
              <div className="muted" style={{ fontSize: 12 }}>
                servers in the yard
              </div>
            </div>
            <div style={{ padding: "18px 20px", gridColumn: "span 2" }}>
              <div className="label">Ask to joinable, last run</div>
              <div className="row gap12" style={{ alignItems: "baseline" }}>
                <div className="disp tnum brass" style={{ fontSize: 40, lineHeight: 1.1 }}>
                  {askMs === null ? "none" : formatSeconds(askMs)}
                </div>
                <div className="muted" style={{ fontSize: 12 }}>
                  {askMs === null ? "No join yet" : "Measured from the boot steps"}
                </div>
              </div>
            </div>
          </div>
        </aside>
        <section className="span2">
          <div className="row between" style={{ marginBottom: 12, gap: 12, flexWrap: "wrap" }}>
            <div className="row gap12" style={{ alignItems: "baseline" }}>
              <h2 className="h2">Catalog</h2>
              <span className="label">
                {sellable} sellable · {Math.max(0, (snapshot?.entries.length ?? 0) - sellable)} berths open
              </span>
            </div>
            {loaded.live ? null : <span className="fixture">Catalog is not published</span>}
          </div>
          {snapshot ? (
            <div className="card" style={{ overflow: "auto" }}>
              <table className="data">
                <thead>
                  <tr>
                    <th>Berth</th>
                    <th>Game</th>
                    <th>Players</th>
                    <th>Boot time</th>
                    <th>Price</th>
                    <th>Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {snapshot.entries.map((entry) =>
                    entry.status === "sellable" ? (
                      <tr key={entry.id}>
                        <td className="mono brass">{entry.berth}</td>
                        <td>
                          <div className="row gap12">
                            <div className="tile stub">{entry.monogram}</div>
                            <div>
                              <div style={{ fontWeight: 600 }}>{entry.label}</div>
                              <div className="muted" style={{ fontSize: 12 }}>
                                Small test world. Boots fast.
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="mono">
                          {entry.players_min} to {entry.players_max}
                        </td>
                        <td className="mono">about {entry.boot_seconds} s</td>
                        <td className="mono">{formatUsd(entry.price_cents)} session</td>
                        <td>
                          <span className="badge sell">Sellable</span>
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <Link className="btn pri sm" href="/concierge?game=stub">
                            Get a quote
                          </Link>
                        </td>
                      </tr>
                    ) : (
                      <tr key={entry.id}>
                        <td className="mono muted">{entry.berth}</td>
                        <td>
                          <div className="row gap12">
                            <div className="tile open">··</div>
                            <div>
                              <div className="muted">Coming later</div>
                              <div className="muted" style={{ fontSize: 12 }}>
                                Berth open. Not on sale.
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="muted mono">Not set</td>
                        <td className="muted mono">Not set</td>
                        <td className="muted mono">Not quoted</td>
                        <td>
                          <span className="badge">Not sold</span>
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <button className="btn ghost sm" type="button" disabled>
                            Not sold yet
                          </button>
                        </td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="card plate pad">
              <p>The catalog has not been published.</p>
            </div>
          )}
        </section>
      </div>
      <section className="yard" style={{ paddingTop: 0 }}>
        <div className="steps span2">
          <div className="row gap16" style={{ padding: "16px 4px", borderTop: "1px solid var(--border)", alignItems: "flex-start" }}>
            <span className="mono brass">01</span>
            <div>
              <div className="h3">Ask</div>
              <p className="muted" style={{ marginTop: 4 }}>
                Type or say it in plain words. The concierge picks the game, size and time.
              </p>
            </div>
          </div>
          <div className="row gap16" style={{ padding: "16px 4px", borderTop: "1px solid var(--border)", alignItems: "flex-start" }}>
            <span className="mono brass">02</span>
            <div>
              <div className="h3">Hold</div>
              <p className="muted" style={{ marginTop: 4 }}>
                The berth and price are held for 10 minutes. Nothing is charged during a hold.
              </p>
            </div>
          </div>
          <div className="row gap16" style={{ padding: "16px 4px", borderTop: "1px solid var(--border)", alignItems: "flex-start" }}>
            <span className="mono brass">03</span>
            <div>
              <div className="h3">Join</div>
              <p className="muted" style={{ marginTop: 4 }}>
                Start the free trial, or pay with Stripe test mode when a test key is set. You get a join address on this machine.
              </p>
            </div>
          </div>
        </div>
      </section>
    </>
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
