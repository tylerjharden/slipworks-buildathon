"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { formatEtClock, formatUsd, windowLabel } from "@/lib/format.ts"

type Quote = { id: string; price_cents: number; players: number; start_at: string; end_at: string }
type Hold = { id: string; expires_at: string }
type Loaded = {
  status: string
  title: string
  code: string
  quote: Quote | null
  hold: Hold | null
  serverId: string | null
  berth: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function Book({ bookingId }: { bookingId: string }) {
  const router = useRouter()
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [step, setStep] = useState<"quote" | "hold" | "pay">("quote")
  const [email, setEmail] = useState("")
  const [card, setCard] = useState("")
  const [expiry, setExpiry] = useState("")
  const [cvc, setCvc] = useState("")
  const [idle, setIdle] = useState<30 | 180>(30)
  const [busy, setBusy] = useState(false)
  const [left, setLeft] = useState<number | null>(null)
  const [announce, setAnnounce] = useState("")
  const marks = useRef(new Set<number>())

  useEffect(() => {
    let gone = false
    let timer = 0
    function pull() {
      if (document.documentElement.dataset.session !== "ready") {
        timer = window.setTimeout(pull, 80)
        return
      }
      void fetch(`/api/desk/bookings/${bookingId}`)
      .then((response) => response.json())
      .then((body: unknown) => {
        if (gone || !isRecord(body) || !isRecord(body.booking) || !isRecord(body.meta)) return
        const booking = body.booking
        const quote = isRecord(booking.quote)
          ? {
              id: String(booking.quote.id),
              price_cents: Number(booking.quote.price_cents),
              players: Number(booking.quote.players),
              start_at: String(booking.quote.start_at),
              end_at: String(booking.quote.end_at),
            }
          : null
        const hold = isRecord(booking.hold)
          ? { id: String(booking.hold.id), expires_at: String(booking.hold.expires_at) }
          : null
        const status = typeof booking.status === "string" ? booking.status : "quoted"
        const next: Loaded = {
          status,
          title: String(body.meta.title ?? "Stub"),
          code: String(body.meta.code ?? ""),
          quote,
          hold,
          serverId: typeof booking.server_id === "string" ? booking.server_id : null,
          berth: "01",
        }
        setLoaded(next)
        if (status === "held") setStep("hold")
        if (status === "booting" || status === "joinable" || status === "boot_failed") {
          if (next.serverId) router.replace(`/servers/${next.serverId}`)
        }
      })
    }
    pull()
    return () => {
      gone = true
      window.clearTimeout(timer)
    }
  }, [bookingId, router])

  useEffect(() => {
    if (!loaded?.hold || step === "quote") return
    const tick = () => {
      const ms = Date.parse(loaded.hold?.expires_at ?? "") - Date.now()
      setLeft(ms)
      const seconds = Math.floor(ms / 1000)
      for (const mark of [300, 60, 30]) {
        if (seconds <= mark && seconds > 0 && !marks.current.has(mark)) {
          marks.current.add(mark)
          setAnnounce(`Hold has ${mark} seconds left`)
        }
      }
      if (seconds <= 0) setAnnounce("Hold ended")
    }
    tick()
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [loaded, step])

  if (!loaded?.quote) return <p className="page muted">Loading the booking.</p>
  const quote = loaded.quote
  const hours = Math.max(1, Math.round((Date.parse(quote.end_at) - Date.parse(quote.start_at)) / 3_600_000))
  const hourly = Math.round(quote.price_cents / hours)
  const clock = left === null ? "" : left <= 0 ? "00:00" : formatClock(left)
  const expired = left !== null && left <= 0

  async function hold() {
    setBusy(true)
    const response = await fetch("/api/v1/holds", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": `hold-${quote.id}` },
      body: JSON.stringify({ quote_id: quote.id }),
    })
    setBusy(false)
    if (!response.ok) {
      toast.error(await messageOf(response))
      return
    }
    const body: unknown = await response.json()
    if (isRecord(body) && isRecord(body.hold)) {
      setLoaded({ ...loaded!, hold: { id: String(body.hold.id), expires_at: String(body.hold.expires_at) }, status: "held" })
    }
    setStep("hold")
  }

  async function release() {
    if (!loaded?.hold) return
    const response = await fetch(`/api/v1/holds/${loaded.hold.id}/release`, { method: "POST" })
    if (!response.ok) {
      toast.error(await messageOf(response))
      return
    }
    router.push("/concierge")
  }

  async function pay() {
    if (!loaded?.hold) return
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast.error("Enter an email for the receipt.")
      return
    }
    const digits = card.replace(/\s/g, "")
    if (!/^\d{12,19}$/.test(digits) || !/^\d{2}\s*\/\s*\d{2}$/.test(expiry) || !/^\d{3,4}$/.test(cvc)) {
      toast.error("Check the test card fields.")
      return
    }
    const outcome = digits.endsWith("0002") ? "decline" : "capture"
    setBusy(true)
    const response = await fetch("/api/desk/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        hold_id: loaded.hold.id,
        email,
        idle_minutes: idle,
        outcome,
        idempotency_key: `pay-${loaded.hold.id}-${outcome}`,
      }),
    })
    setBusy(false)
    if (!response.ok) {
      toast.error(await messageOf(response))
      return
    }
    const body: unknown = await response.json()
    const serverId = isRecord(body) && typeof body.server_id === "string" ? body.server_id : null
    if (!serverId) {
      toast.error("Payment cleared, and the server id is still missing.")
      return
    }
    router.push(`/servers/${serverId}`)
  }

  return (
    <div className="page">
      <p className="label" style={{ marginBottom: 6 }}>
        Booking {loaded.code} · Stub · {quote.players} players
      </p>
      <div className="row between" style={{ gap: 16, flexWrap: "wrap", marginBottom: 20 }}>
        <h1 className="disp" style={{ fontSize: 40, lineHeight: 1 }}>
          {loaded.title}
        </h1>
        <ol className="row gap12" style={{ listStyle: "none" }}>
          <Step n="1" label="Quote" on={step === "quote"} />
          <Step n="2" label="Hold" on={step === "hold"} />
          <Step n="3" label="Checkout" on={step === "pay"} />
        </ol>
      </div>
      <p className="sr" aria-live="polite" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden" }}>
        {announce}
      </p>
      <div className="narrow">
        {step === "quote" ? (
          <section className="card plate">
            <div className="statelabel" style={{ padding: "16px 20px 0" }}>
              <b>1</b>Quote
            </div>
            <div className="hd">
              <span className="h3">Your quote</span>
              <span className="badge">Valid 15 min</span>
            </div>
            <div className="pad" style={{ display: "grid", gap: 16 }}>
              <div className="row gap12">
                <div className="tile stub">ST</div>
                <div>
                  <div style={{ fontWeight: 600 }}>Stub</div>
                  <div className="muted mono" style={{ fontSize: 12 }}>
                    {windowLabel(quote.start_at, quote.end_at, new Date())}
                  </div>
                </div>
              </div>
              <dl className="dl">
                <dt>
                  Server time · {hours} h × {formatUsd(hourly)}
                </dt>
                <dd>{formatUsd(quote.price_cents)}</dd>
                <dt>Player slots · {quote.players}</dt>
                <dd>included</dd>
                <dt>World save</dt>
                <dd>included</dd>
                <dt>Join password</dt>
                <dd>included</dd>
              </dl>
              <div className="row between">
                <span className="muted">Total</span>
                <span className="disp tnum" style={{ fontSize: 44 }}>
                  {formatUsd(quote.price_cents)}
                </span>
              </div>
              <p className="muted" style={{ fontSize: 12.5 }}>
                The server stops when it sits empty for 30 minutes. You pay for {hours} hours at most.
              </p>
              <button className="btn pri lg" type="button" disabled={busy} onClick={() => void hold()}>
                Hold for 10 min
              </button>
              <Link className="btn ghost" href="/concierge">
                Back to chat
              </Link>
            </div>
          </section>
        ) : null}
        {step === "hold" && loaded.hold ? (
          <section className="card plate">
            <div className="statelabel" style={{ padding: "16px 20px 0" }}>
              <b>2</b>Hold
            </div>
            <div className="hd">
              <span className="h3">{expired ? "Hold ended" : "Berth held"}</span>
              <span className="badge boot">{expired ? "Ended" : "Holding"}</span>
            </div>
            <div className="pad" style={{ display: "grid", gap: 16 }}>
              <div style={{ textAlign: "center" }}>
                <div className="label">Time left on hold</div>
                <div className={left !== null && left < 60_000 ? "mono tnum clock low" : "mono tnum brass"} style={{ fontSize: 72, lineHeight: 1 }} aria-live="off">
                  {clock}
                </div>
                <div className="muted mono" style={{ marginTop: 8 }}>
                  Held until {formatEtClock(loaded.hold.expires_at)}
                </div>
              </div>
              <ul style={{ display: "grid", gap: 8, listStyle: "none" }}>
                <li>Berth {loaded.berth} reserved in Pool A</li>
                <li>Price locked at {formatUsd(quote.price_cents)}</li>
                <li>Nothing charged yet</li>
              </ul>
              {expired ? (
                <p>Hold ended. Ask again to get a new quote.</p>
              ) : (
                <button className="btn pri lg" type="button" onClick={() => setStep("pay")}>
                  Continue to checkout
                </button>
              )}
              <button className="btn ghost" type="button" onClick={() => void release()}>
                Release hold
              </button>
            </div>
          </section>
        ) : null}
        {step === "pay" && loaded.hold ? (
          <section className="card plate">
            <div className="statelabel" style={{ padding: "16px 20px 0" }}>
              <b>3</b>Checkout
            </div>
            <div className="hd">
              <span className="h3">Checkout</span>
              <span className="badge">Test mode</span>
            </div>
            <form
              className="pad"
              style={{ display: "grid", gap: 14 }}
              onSubmit={(event) => {
                event.preventDefault()
                void pay()
              }}
            >
              <p className="muted">
                Test mode. A number ending 0002 is declined. The digits stay in this browser.
              </p>
              <label>
                <span className="label">Email for receipt</span>
                <input className="field" style={{ marginTop: 6 }} autoComplete="email" placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} />
              </label>
              <div className="paybox">
                <span className="label">Payment</span>
                <input className="field" inputMode="numeric" autoComplete="cc-number" aria-label="Card number" placeholder="Card number" value={card} onChange={(event) => setCard(event.target.value)} />
                <div className="row gap8">
                  <input className="field" autoComplete="cc-exp" aria-label="Expiry" placeholder="MM / YY" value={expiry} onChange={(event) => setExpiry(event.target.value)} />
                  <input className="field" autoComplete="cc-csc" aria-label="CVC" placeholder="CVC" value={cvc} onChange={(event) => setCvc(event.target.value)} />
                </div>
              </div>
              <label className="row gap8">
                <input type="checkbox" checked={idle === 30} onChange={(event) => setIdle(event.target.checked ? 30 : 180)} />
                Stop when empty for 30 minutes
              </label>
              <div className="row between">
                <span className="muted">Due now</span>
                <span className="disp tnum" style={{ fontSize: 32 }}>
                  {formatUsd(quote.price_cents)}
                </span>
              </div>
              <button className="btn pri lg" type="submit" disabled={busy || expired}>
                Pay {formatUsd(quote.price_cents)} and boot
              </button>
              <p className="muted" style={{ textAlign: "center", fontSize: 12 }}>
                Boot starts the moment payment clears.
              </p>
            </form>
          </section>
        ) : null}
      </div>
    </div>
  )
}

function Step({ n, label, on }: { n: string; label: string; on: boolean }) {
  return (
    <li className="row gap8">
      <span className="mono" style={{ width: 22, height: 22, display: "grid", placeItems: "center", borderRadius: 3, border: "1px solid var(--border)", background: on ? "var(--primary)" : "transparent", color: on ? "var(--primary-foreground)" : "var(--muted-foreground)" }}>
        {n}
      </span>
      <span style={{ color: on ? "var(--foreground)" : "var(--muted-foreground)" }}>{label}</span>
    </li>
  )
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
}

async function messageOf(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null)
  if (isRecord(body) && isRecord(body.error) && typeof body.error.message === "string") return body.error.message
  return "That did not go through."
}
