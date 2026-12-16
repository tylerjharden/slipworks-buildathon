"use client"

import { useRouter } from "next/navigation"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { formatEtClock, formatSeconds } from "@/lib/format.ts"

type Step = { name: string; state: "done" | "active" | "waiting" | "failed"; duration_ms: number | null }
type View = {
  title: string
  code: string
  started_at: string
  ask_to_joinable_ms: number | null
  logs: { stamp: string; line: string }[]
  server: {
    id: string
    phase: "booting" | "joinable" | "failed" | "stopped"
    join_address: string | null
    password: string | null
    invite_path: string | null
    players_online: number
    players_max: number
    ends_at: string
    idle_stop_minutes: number
    berth: string
    pool: string
    steps: Step[]
    failure: { step: string; message: string } | null
  }
}

const LABELS: Record<string, string> = {
  reserve_berth: "Reserve berth",
  pull_image: "Pull server image",
  write_world: "Write world config",
  start_process: "Start server process",
  health_check: "Health check",
  open_join: "Open join address",
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function ServerView({ serverId }: { serverId: string }) {
  const router = useRouter()
  const [view, setView] = useState<View | null>(null)
  const [showPassword, setShowPassword] = useState(false)
  const [copied, setCopied] = useState("")
  const [confirmStop, setConfirmStop] = useState(false)

  useEffect(() => {
    let gone = false
    let wait = 0
    async function pull() {
      if (document.documentElement.dataset.session !== "ready") {
        wait = window.setTimeout(() => void pull(), 80)
        return
      }
      const response = await fetch(`/api/desk/servers/${serverId}`)
      if (!response.ok) return
      const body: unknown = await response.json()
      if (!gone && isView(body)) setView(body)
    }
    void pull()
    const timer = window.setInterval(() => void pull(), 1000)
    return () => {
      gone = true
      window.clearTimeout(wait)
      window.clearInterval(timer)
    }
  }, [serverId])

  if (!view) return <p className="page muted">Loading the server.</p>
  const server = view.server
  const done = server.steps.filter((step) => step.state === "done").length
  const active = server.steps.findIndex((step) => step.state === "active" || step.state === "failed")
  const stepNo = server.phase === "joinable" || server.phase === "stopped" ? 6 : Math.max(1, active + 1)

  async function copy(value: string, label: string) {
    await navigator.clipboard.writeText(value)
    setCopied(label)
  }

  async function stop() {
    const response = await fetch(`/api/desk/servers/${serverId}/stop`, { method: "POST" })
    if (!response.ok) {
      toast.error("The server did not stop.")
      return
    }
    setConfirmStop(false)
    router.refresh()
  }

  async function extend() {
    const response = await fetch(`/api/desk/servers/${serverId}/extend`, { method: "POST" })
    if (!response.ok) {
      toast.error("The hour was not added.")
      return
    }
    toast.success("Added 1 hour.")
  }

  async function retry() {
    const response = await fetch(`/api/desk/servers/${serverId}/retry`, { method: "POST" })
    if (!response.ok) {
      toast.error("The boot did not retry.")
    }
  }

  return (
    <div className="page">
      <p className="label" style={{ marginBottom: 6 }}>
        Server · {view.title} · Stub
      </p>
      <h1 className="disp" style={{ fontSize: 40, lineHeight: 1, marginBottom: 20 }}>
        {server.phase === "joinable" ? "Ready to join" : server.phase === "failed" ? "Boot failed" : server.phase === "stopped" ? "Stopped" : "Getting it ready"}
      </h1>
      <div className="boot-grid">
        <section className="card plate">
          <div className="hd">
            <div className="row gap12">
              <span className="h3">{server.phase === "joinable" ? "Ready to join" : "Getting it ready"}</span>
              <PhaseBadge phase={server.phase} />
            </div>
            {server.phase === "joinable" && view.ask_to_joinable_ms !== null ? (
              <span className="mono muted">boot {formatSeconds(view.ask_to_joinable_ms)}</span>
            ) : (
              <span className="mono tnum brass">{elapsed(view.started_at)}</span>
            )}
          </div>
          <div className="pad" style={{ display: "grid", gap: 16 }}>
            <div>
              <div className="row between" style={{ marginBottom: 8 }}>
                <span>Step {stepNo} of 6</span>
                <span className="muted mono">{done} done</span>
              </div>
              <div className="prog" style={{ height: 8 }}>
                <i style={{ width: `${(done / 6) * 100}%` }} />
              </div>
            </div>
            <ol style={{ listStyle: "none", display: "grid", gap: 12 }}>
              {server.steps.map((step) => (
                <li key={step.name} className="row gap12">
                  <StepDot state={step.state} />
                  <div className="grow">
                    <div style={{ color: step.state === "waiting" ? "var(--muted-foreground)" : "var(--foreground)" }}>{LABELS[step.name] ?? step.name}</div>
                    {step.name === "reserve_berth" ? (
                      <div className="muted mono" style={{ fontSize: 12 }}>
                        Pool {server.pool} · berth {server.berth}
                      </div>
                    ) : null}
                    {step.name === "pull_image" ? <div className="muted mono" style={{ fontSize: 12 }}>stub:1.4</div> : null}
                  </div>
                  <span className="mono tnum muted" style={{ fontSize: 12 }}>
                    {step.state === "done" && step.duration_ms !== null ? formatSeconds(step.duration_ms) : step.state}
                  </span>
                </li>
              ))}
            </ol>
            <div className="log" aria-label="Boot log">
              {view.logs.map((line) => (
                <div key={`${line.stamp}-${line.line}`}>
                  <span className="brass">{line.stamp}</span> {line.line}
                </div>
              ))}
            </div>
            {server.failure ? <p className="alert">{server.failure.message}</p> : null}
          </div>
        </section>
        <section className="card plate">
          <div className="hd">
            <span className="h3">Join</span>
            <span className="mono muted">{view.code}</span>
          </div>
          <div className="pad" style={{ display: "grid", gap: 14 }}>
            {server.phase === "joinable" && server.join_address ? (
              <>
                <label>
                  <span className="label">Join address</span>
                  <div className="row" style={{ marginTop: 6, border: "1px solid var(--primary)", borderRadius: 6, overflow: "hidden" }}>
                    <span className="mono grow" style={{ padding: "12px 14px", fontSize: 20 }}>
                      {server.join_address}
                    </span>
                    <button className="btn pri" type="button" onClick={() => void copy(server.join_address ?? "", "address")}>
                      Copy
                    </button>
                  </div>
                </label>
                {copied === "address" ? <p className="ok">Copied</p> : null}
                <label>
                  <span className="label">Password</span>
                  <div className="row gap8" style={{ marginTop: 6 }}>
                    <span className="field mono grow" style={{ display: "flex", alignItems: "center" }}>
                      {showPassword ? server.password : "••••••••"}
                    </span>
                    <button className="btn out" type="button" onClick={() => setShowPassword((value) => !value)}>
                      {showPassword ? "Hide" : "Show"}
                    </button>
                    <button className="btn out" type="button" onClick={() => void copy(server.password ?? "", "password")}>
                      Copy
                    </button>
                  </div>
                </label>
                {server.invite_path ? (
                  <label>
                    <span className="label">Invite link for your group</span>
                    <div className="row gap8" style={{ marginTop: 6 }}>
                      <span className="field mono grow" style={{ display: "flex", alignItems: "center" }}>
                        {server.invite_path}
                      </span>
                      <button className="btn out" type="button" onClick={() => void copy(server.invite_path ?? "", "invite")}>
                        Copy link
                      </button>
                    </div>
                  </label>
                ) : null}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", border: "1px solid var(--border)", borderRadius: 6 }}>
                  <Stat label="Players" value={`${server.players_online} / ${server.players_max}`} />
                  <Stat label="Ends" value={formatEtClock(server.ends_at).replace(" ET", "")} />
                  <Stat label="Idle stop" value={`${server.idle_stop_minutes} min`} />
                </div>
                <button className="btn out" type="button" onClick={() => void extend()}>
                  Add 1 hour
                </button>
                <button className="btn dest" type="button" onClick={() => setConfirmStop(true)}>
                  Stop
                </button>
              </>
            ) : server.phase === "failed" ? (
              <button className="btn pri" type="button" onClick={() => void retry()}>
                Retry boot
              </button>
            ) : (
              <p className="muted">The join address opens when the last step finishes.</p>
            )}
          </div>
        </section>
      </div>
      {confirmStop ? (
        <dialog open className="palette" aria-label="Stop the server">
          <div className="pad" style={{ display: "grid", gap: 12 }}>
            <h2 className="h3">Stop {view.title}?</h2>
            <p>Players will be disconnected. The world is saved.</p>
            <div className="row gap8">
              <button className="btn dest" type="button" onClick={() => void stop()}>
                Stop
              </button>
              <button className="btn ghost" type="button" onClick={() => setConfirmStop(false)}>
                Keep it running
              </button>
            </div>
          </div>
        </dialog>
      ) : null}
    </div>
  )
}

function PhaseBadge({ phase }: { phase: View["server"]["phase"] }) {
  if (phase === "joinable") return <span className="badge live">Running</span>
  if (phase === "failed") return <span className="badge fail">Failed</span>
  if (phase === "stopped") return <span className="badge">Stopped</span>
  return <span className="badge boot">Booting</span>
}

function StepDot({ state }: { state: Step["state"] }) {
  const background = state === "done" ? "var(--primary)" : "transparent"
  const border = state === "waiting" ? "1px solid var(--border)" : "2px solid var(--primary)"
  return <span aria-hidden="true" style={{ width: 16, height: 16, borderRadius: "50%", background, border, display: "inline-block" }} />
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ padding: 12 }}>
      <div className="label">{label}</div>
      <div className="disp tnum" style={{ fontSize: 24 }}>
        {value}
      </div>
    </div>
  )
}

function elapsed(started: string): string {
  const ms = Math.max(0, Date.now() - Date.parse(started))
  const total = Math.floor(ms / 1000)
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `T+${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
}

function isView(value: unknown): value is View {
  if (!isRecord(value) || !isRecord(value.server) || !Array.isArray(value.logs) || !Array.isArray(value.server.steps)) return false
  return typeof value.title === "string" && typeof value.server.phase === "string"
}
