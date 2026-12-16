"use client"

import { useRouter } from "next/navigation"
import { useState } from "react"

const CHIPS = ["6 friends, tonight", "Just me, test a world", "4 players, Saturday afternoon"]

export function AskBox({ initial = "" }: { initial?: string }) {
  const router = useRouter()
  const [text, setText] = useState(initial)

  function go(value: string) {
    const trimmed = value.trim()
    if (!trimmed) return
    router.push(`/concierge?q=${encodeURIComponent(trimmed)}`)
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        go(text)
      }}
    >
      <div className="card plate" style={{ marginTop: 28, padding: 10, display: "flex", alignItems: "center", gap: 10, maxWidth: 760 }}>
        <label className="sr" htmlFor="ask" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden" }}>
          What do you want to play
        </label>
        <input
          id="ask"
          className="field grow"
          style={{ background: "transparent", border: 0 }}
          value={text}
          placeholder='Say what you want. Try "6 friends, tonight"'
          onChange={(event) => setText(event.target.value)}
        />
        <button className="btn pri lg" type="submit">
          Ask
        </button>
      </div>
      <div className="row gap8" style={{ marginTop: 12, flexWrap: "wrap" }}>
        {CHIPS.map((chip) => (
          <button key={chip} className="chip" type="button" onClick={() => go(chip)}>
            {chip}
          </button>
        ))}
      </div>
    </form>
  )
}
