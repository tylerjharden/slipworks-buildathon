export type StageServer = {
  name: string
  phase: "running" | "booting" | "stopped" | "failed"
  players: string
  pool: "A" | "B"
  berth: string
}

export const stageServers: StageServer[] = [
  { name: "Crew 6 tonight", phase: "running", players: "0 / 6", pool: "A", berth: "01" },
  { name: "Thursday build", phase: "running", players: "2 / 4", pool: "A", berth: "02" },
  { name: "Test berth", phase: "booting", players: "0 / 1", pool: "A", berth: "03" },
  { name: "Weekend long", phase: "running", players: "1 / 8", pool: "B", berth: "01" },
  { name: "Solo sandbox", phase: "running", players: "1 / 1", pool: "B", berth: "02" },
  { name: "Late shift", phase: "running", players: "0 / 4", pool: "B", berth: "03" },
  { name: "Old save", phase: "stopped", players: "0 / 4", pool: "A", berth: "04" },
  { name: "Demo night", phase: "failed", players: "0 / 6", pool: "B", berth: "04" },
]

export const stagePlayers = ["player_01", "player_02", "player_03", "player_04"]
