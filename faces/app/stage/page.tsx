import { ExampleStop } from "@/components/example-stop.tsx"
import { stagePlayers, stageServers } from "@/lib/stage.ts"

export default function StagePage() {
  const running = stageServers.filter((server) => server.phase === "running").length
  return (
    <div className="page">
      <div className="row between" style={{ marginBottom: 16, gap: 12, flexWrap: "wrap" }}>
        <div>
          <p className="label brass">Stage · studio</p>
          <h1 className="h2" style={{ marginTop: 8 }}>
            Example Studio
          </h1>
        </div>
        <span className="fixture">Example values</span>
      </div>
      <div className="row gap16" style={{ marginBottom: 16, flexWrap: "wrap" }}>
        <span className="badge">{running} running</span>
        <span className="badge boot">1 booting</span>
        <span className="badge">1 stopped</span>
        <span className="badge fail">1 failed</span>
        <span className="mono muted">Pool A · 4 of 6 berths</span>
        <span className="mono muted">Pool B · 4 of 6 berths</span>
      </div>
      <div className="card" style={{ overflow: "auto" }}>
        <table className="data">
          <thead>
            <tr>
              <th>Server</th>
              <th>Pool</th>
              <th>Berth</th>
              <th>Players</th>
              <th>Join</th>
              <th>Phase</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {stageServers.map((server) => (
              <tr key={server.name}>
                <td>{server.name}</td>
                <td className="mono">{server.pool}</td>
                <td className="mono">{server.berth}</td>
                <td className="mono">{server.players}</td>
                <td className="mono">join.example:30000</td>
                <td className="mono">{server.phase}</td>
                <td>{server.phase === "running" ? <ExampleStop name={server.name} /> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted" style={{ marginTop: 16 }}>
        Players on the example row: {stagePlayers.join(", ")}. Copy join always uses join.example:30000.
      </p>
    </div>
  )
}
