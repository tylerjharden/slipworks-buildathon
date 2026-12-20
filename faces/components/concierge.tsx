"use client"

import { useChat } from "@ai-sdk/react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { Mark } from "@/components/mark.tsx"
import { formatSeconds, formatUsd } from "@/lib/format.ts"

type Plan = { players: number; hours: number; label: string; password: boolean; startAt: string; endAt: string }

type NexusData = {
  run_id: string
  booking_id: string | null
  latency_ms: number
  live: boolean
  response_model: string
  notice: string | null
  code: string
  plan: Plan | null
}

type QuoteView = {
  id: string
  price_cents: number
  players: number
  start_at: string
  end_at: string
}

const CHIPS = ["6 friends, tonight", "Just me, test a world", "4 players, Saturday afternoon", "Make it 6 hours", "Start at 21:00"]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function asNexus(value: unknown): NexusData | null {
  if (!isRecord(value) || typeof value.run_id !== "string") return null
  const plan = isRecord(value.plan)
    ? {
        players: Number(value.plan.players),
        hours: Number(value.plan.hours),
        label: String(value.plan.label),
        password: Boolean(value.plan.password),
        startAt: String(value.plan.startAt),
        endAt: String(value.plan.endAt),
      }
    : null
  return {
    run_id: value.run_id,
    booking_id: typeof value.booking_id === "string" ? value.booking_id : null,
    latency_ms: typeof value.latency_ms === "number" ? value.latency_ms : 0,
    live: value.live === true,
    response_model: typeof value.response_model === "string" ? value.response_model : "mock",
    notice: typeof value.notice === "string" ? value.notice : null,
    code: typeof value.code === "string" ? value.code : "",
    plan,
  }
}

export function Concierge() {
  const params = useSearchParams()
  const { messages, sendMessage, status, stop, error } = useChat()
  const [draft, setDraft] = useState("")
  const [mode, setMode] = useState<"text" | "voice">("text")
  const [listening, setListening] = useState(false)
  const [micNote, setMicNote] = useState<string | null>(null)
  const sent = useRef(false)
  const scroller = useRef<HTMLDivElement>(null)
  const recognition = useRef<{ stop: () => void } | null>(null)

  useEffect(() => {
    let timer = 0
    function trySend() {
      if (sent.current) return
      if (document.documentElement.dataset.session !== "ready") {
        timer = window.setTimeout(trySend, 80)
        return
      }
      const query = params.get("q")
      const game = params.get("game")
      const text = query ?? (game === "stub" ? "6 friends, tonight" : "")
      if (!text) return
      sent.current = true
      void sendMessage({ text }, { body: { inputMode: "text" } })
    }
    trySend()
    return () => window.clearTimeout(timer)
  }, [params, sendMessage])

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
  }, [messages, status])

  async function submit(text: string, inputMode: "text" | "voice") {
    const trimmed = text.trim()
    if (!trimmed || status === "streaming" || status === "submitted") return
    setDraft("")
    setMode("text")
    await sendMessage({ text: trimmed }, { body: { inputMode } })
  }

  function listen() {
    const host = window as Window & {
      SpeechRecognition?: new () => SpeechHandle
      webkitSpeechRecognition?: new () => SpeechHandle
    }
    const Ctor = host.SpeechRecognition ?? host.webkitSpeechRecognition
    if (!Ctor) {
      setMicNote("This browser has no speech recognition. Type the ask instead.")
      return
    }
    const rec = new Ctor()
    rec.lang = "en-US"
    rec.onresult = (event) => {
      const said = event.results[0]?.[0]?.transcript ?? ""
      setDraft(said)
      setMode("voice")
      setListening(false)
    }
    rec.onerror = () => {
      setListening(false)
      setMicNote("The microphone is blocked. Type the ask instead.")
    }
    rec.onend = () => setListening(false)
    recognition.current = rec
    setMicNote(null)
    setListening(true)
    try {
      rec.start()
    } catch {
      setListening(false)
      setMicNote("The microphone is blocked. Type the ask instead.")
    }
  }

  const latest = latestNexus(messages)
  const busy = status === "streaming" || status === "submitted"

  return (
    <div className="page split">
      <section>
        <p className="label brass">Concierge</p>
        <h1 className="h2" style={{ margin: "8px 0 16px" }}>
          Ask for the server
        </h1>
        <div ref={scroller} style={{ display: "grid", gap: 12, minHeight: 280 }} aria-live="polite">
          {messages.length === 0 ? (
            <p className="muted">Say who is playing and when. Stub is the one game on sale.</p>
          ) : null}
          {messages.map((message) => (
            <article key={message.id} className={message.role === "user" ? "bubble user" : "bubble bot"}>
              {message.role === "assistant" ? (
                <div className="row gap8" style={{ marginBottom: 8 }}>
                  <Mark />
                  <span className="label">Concierge</span>
                </div>
              ) : null}
              {message.parts.map((part, index) => {
                if (part.type === "text") return <p key={`${message.id}-${index}`}>{part.text}</p>
                if (part.type === "data-nexus") {
                  const data = asNexus(part.data)
                  if (!data) return null
                  return (
                    <div key={`${message.id}-nx`} style={{ marginTop: 10 }}>
                      <p className="mono" style={{ fontSize: 12 }}>
                        {data.live ? `Nexus ${formatSeconds(data.latency_ms)}` : `Quote ${formatSeconds(data.latency_ms)}`}
                      </p>
                      {data.notice ? <p className="muted" style={{ marginTop: 6 }}>{data.notice}</p> : null}
                      {data.booking_id ? <QuoteCard bookingId={data.booking_id} /> : null}
                      <p style={{ marginTop: 8 }}>
                        <Link href={`/runs/${data.run_id}`}>Open the timing</Link>
                      </p>
                    </div>
                  )
                }
                if (part.type.startsWith("tool-")) {
                  const output = "output" in part && isRecord(part.output) ? part.output : null
                  const summary = output && typeof output.summary === "string" ? output.summary : part.type.slice(5)
                  const duration = output && typeof output.duration_ms === "number" ? `${output.duration_ms} ms` : ""
                  const state = "state" in part ? String(part.state) : ""
                  return (
                    <p key={`${message.id}-tool-${index}`} className="mono muted" style={{ fontSize: 12, marginTop: 6 }}>
                      {part.type.slice(5)} · {summary} {duration} {state === "output-error" ? "· failed" : ""}
                    </p>
                  )
                }
                return null
              })}
            </article>
          ))}
          {busy ? <p className="muted">Working on the ask.</p> : null}
          {error ? <p className="alert">{error.message}</p> : null}
        </div>
        {micNote ? (
          <p className="alert" style={{ marginTop: 12 }} role="alert">
            {micNote}
          </p>
        ) : null}
        <form
          className="composer"
          style={{ marginTop: 16 }}
          onSubmit={(event) => {
            event.preventDefault()
            void submit(draft, mode)
          }}
        >
          {listening ? <Wave /> : null}
          <label className="sr" htmlFor="composer" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden" }}>
            Message
          </label>
          <textarea
            id="composer"
            value={draft}
            rows={2}
            placeholder={listening ? "Listening" : "6 friends, tonight"}
            onChange={(event) => {
              setDraft(event.target.value)
              setMode("text")
            }}
          />
          <button className="btn out icon" type="button" aria-label={listening ? "Stop listening" : "Speak"} onClick={() => (listening ? recognition.current?.stop() : listen())}>
            {listening ? "Stop" : "Mic"}
          </button>
          {busy ? (
            <button className="btn dest" type="button" onClick={() => stop()}>
              Stop
            </button>
          ) : (
            <button className="btn pri" type="submit">
              Send
            </button>
          )}
        </form>
        <div className="row gap8" style={{ marginTop: 10, flexWrap: "wrap" }}>
          {CHIPS.map((chip) => (
            <button key={chip} className="chip" type="button" onClick={() => void submit(chip, "text")}>
              {chip}
            </button>
          ))}
        </div>
      </section>
      <aside className="card plate">
        <div className="hd">
          <span className="label">Plan</span>
          {latest?.code ? <span className="mono">{latest.code}</span> : null}
        </div>
        <div className="pad">
          {latest?.plan ? (
            <dl className="dl">
              <dt>Game</dt>
              <dd>Stub</dd>
              <dt>Players</dt>
              <dd>{latest.plan.players}</dd>
              <dt>Window</dt>
              <dd>{latest.plan.label}</dd>
              <dt>Hours</dt>
              <dd>{latest.plan.hours}</dd>
              <dt>Password</dt>
              <dd>{latest.plan.password ? "Yes" : "Set at join"}</dd>
            </dl>
          ) : (
            <p className="muted">The plan shows up after the first ask.</p>
          )}
          {latest ? (
            <p className="mono" style={{ marginTop: 16 }}>
              <Link href={`/runs/${latest.run_id}`}>
                {latest.live ? `Nexus ${formatSeconds(latest.latency_ms)}` : `Quote ${formatSeconds(latest.latency_ms)}. Fireworks Nexus did not run.`}
              </Link>
            </p>
          ) : null}
        </div>
      </aside>
    </div>
  )
}

function latestNexus(messages: { parts: ReadonlyArray<{ type: string; data?: unknown }> }[]): NexusData | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message) continue
    for (let partIndex = message.parts.length - 1; partIndex >= 0; partIndex -= 1) {
      const part = message.parts[partIndex]
      if (part?.type === "data-nexus") {
        const data = asNexus(part.data)
        if (data) return data
      }
    }
  }
  return null
}

function QuoteCard({ bookingId }: { bookingId: string }) {
  const router = useRouter()
  const [quote, setQuote] = useState<QuoteView | null>(null)
  const [status, setStatus] = useState("quoted")
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let gone = false
    void fetch(`/api/desk/bookings/${bookingId}`)
      .then((response) => response.json())
      .then((body: unknown) => {
        if (gone || !isRecord(body) || !isRecord(body.booking)) return
        const booking = body.booking
        setStatus(typeof booking.status === "string" ? booking.status : "quoted")
        if (!isRecord(booking.quote)) return
        setQuote({
          id: String(booking.quote.id),
          price_cents: Number(booking.quote.price_cents),
          players: Number(booking.quote.players),
          start_at: String(booking.quote.start_at),
          end_at: String(booking.quote.end_at),
        })
      })
    return () => {
      gone = true
    }
  }, [bookingId])

  if (!quote) return null
  const hours = Math.round((Date.parse(quote.end_at) - Date.parse(quote.start_at)) / 3_600_000)

  async function hold() {
    setBusy(true)
    const response = await fetch("/api/v1/holds", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": `hold-${quote?.id ?? bookingId}` },
      body: JSON.stringify({ quote_id: quote?.id }),
    })
    setBusy(false)
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null)
      const message = isRecord(body) && isRecord(body.error) && typeof body.error.message === "string" ? body.error.message : "The hold did not start."
      toast.error(message)
      return
    }
    router.push(`/book/${bookingId}`)
  }

  return (
    <div className="card" style={{ marginTop: 12, padding: 14 }}>
      <div className="row between">
        <strong>Stub</strong>
        <span className="disp tnum" style={{ fontSize: 28 }}>
          {formatUsd(quote.price_cents)}
        </span>
      </div>
      <p className="muted" style={{ marginTop: 6 }}>
        {quote.players} players · {hours} h window · session price {formatUsd(quote.price_cents)}
      </p>
      {status === "quoted" ? (
        <div className="row gap8" style={{ marginTop: 12 }}>
          <button className="btn pri" type="button" disabled={busy} onClick={() => void hold()}>
            Hold for 10 min
          </button>
          <Link className="btn out" href={`/book/${bookingId}`}>
            Review quote
          </Link>
        </div>
      ) : (
        <Link className="btn pri" style={{ marginTop: 12 }} href={`/book/${bookingId}`}>
          Open booking
        </Link>
      )}
    </div>
  )
}

function Wave() {
  return (
    <span className="wave" aria-hidden="true">
      <i style={{ height: 6 }} />
      <i style={{ height: 14 }} />
      <i style={{ height: 10 }} />
      <i style={{ height: 16 }} />
      <i style={{ height: 8 }} />
    </span>
  )
}

type SpeechHandle = {
  lang: string
  start: () => void
  stop: () => void
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onerror: (() => void) | null
  onend: (() => void) | null
}
