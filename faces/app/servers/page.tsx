"use client"

import Link from "next/link"
import { useEffect, useState } from "react"

type Row = { id: string; phase: string; title: string; code: string; players_online: number; players_max: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export default function ServersPage() {
  const [rows, setRows] = useState<Row[] | null>(null)

  useEffect(() => {
    let timer = 0
    function pull() {
      if (document.documentElement.dataset.session !== "ready") {
        timer = window.setTimeout(pull, 80)
        return
      }
      void fetch("/api/desk/servers")
        .then((response) => response.json())
        .then((body: unknown) => {
          if (!isRecord(body) || !Array.isArray(body.servers)) return
          const next = body.servers.filter(isRecord).map((row) => ({
            id: String(row.id),
            phase: String(row.phase),
            title: String(row.title),
            code: String(row.code),
            players_online: Number(row.players_online),
            players_max: Number(row.players_max),
          }))
          setRows(next)
        })
    }
    pull()
    return () => window.clearTimeout(timer)
  }, [])

  return (
    <div className="page">
      <p className="label brass">Servers</p>
      <h1 className="h2" style={{ margin: "8px 0 16px" }}>
        Your servers
      </h1>
      {rows === null ? <p className="muted">Loading.</p> : null}
      {rows && rows.length === 0 ? (
        <p className="muted">
          No server yet. <Link href="/concierge">Ask the concierge.</Link>
        </p>
      ) : null}
      {rows && rows.length > 0 ? (
        <div className="card" style={{ overflow: "auto" }}>
          <table className="data">
            <thead>
              <tr>
                <th>Name</th>
                <th>Code</th>
                <th>Players</th>
                <th>Phase</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>{row.title}</td>
                  <td className="mono">{row.code}</td>
                  <td className="mono">
                    {row.players_online} / {row.players_max}
                  </td>
                  <td className="mono">{row.phase}</td>
                  <td>
                    <Link href={`/servers/${row.id}`}>Open</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  )
}
