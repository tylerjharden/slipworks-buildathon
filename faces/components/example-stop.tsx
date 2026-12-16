"use client"

import { useState } from "react"

export function ExampleStop({ name }: { name: string }) {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState("")

  return (
    <>
      <button className="btn dest sm" type="button" onClick={() => setOpen(true)}>
        Stop
      </button>
      {open ? (
        <dialog open className="palette" aria-label={`Stop ${name}`}>
          <div className="pad" style={{ display: "grid", gap: 12 }}>
            <h2 className="h3">Stop {name}?</h2>
            <p>This is the example fleet. Stop does not call the API.</p>
            <div className="row gap8">
              <button
                className="btn dest"
                type="button"
                onClick={() => {
                  setNote("Left on the example fleet.")
                  setOpen(false)
                }}
              >
                Stop
              </button>
              <button className="btn ghost" type="button" onClick={() => setOpen(false)}>
                Keep it running
              </button>
            </div>
          </div>
        </dialog>
      ) : null}
      {note ? <p className="muted">{note}</p> : null}
    </>
  )
}
