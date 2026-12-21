import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { isAbsolute, join, relative, resolve } from "node:path"
import { judgeTitle } from "./hosted.ts"

export type FactorioLaunchInput = {
  binaryPath: string
  operatorAuthorized: boolean
  repoRoot: string
  port: number
  root: string
}

export type FactorioPlan = {
  args: readonly string[]
  directory: string
  savePath: string
  configPath: string
  settingsPath: string
  consoleLogPath: string
  serverIdPath: string
}

export type FactorioPhase = "starting" | "ready" | "saving" | "stopping" | "stopped" | "failed"

const READY_LINE = "changing state from(CreatingGame) to(InGame)"
const SETTINGS = '{"name":"private","description":"","tags":[],"max_players":1,"visibility":{"public":false,"lan":false},"username":"","password":"","token":"","game_password":"","require_user_verification":false,"allow_commands":"admins-only","auto_pause":true,"autosave_interval":10,"autosave_slots":1,"autosave_only_on_server":true}\n'
const SAVE_TIMEOUT_MS = 3000
const STOP_GRACE_MS = 3000
const STOP_FORCE_MS = 3000
const POLL_MS = 50

const sleep = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms) })

const isInside = (candidate: string, base: string): boolean => {
  const rel = relative(base, candidate)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

const realOrResolved = (path: string): string => {
  if (!existsSync(path)) return resolve(path)
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

const gate = (input: FactorioLaunchInput): string => {
  if (!Number.isInteger(input.port) || input.port < 30200 || input.port > 30211) {
    throw new Error("port is outside the hosted range")
  }
  if (!isAbsolute(input.root)) throw new Error("world_path_inside_repo")
  const repo = realOrResolved(input.repoRoot)
  const root = realOrResolved(input.root)
  if (isInside(root, repo)) throw new Error("world_path_inside_repo")
  const verdict = judgeTitle("factorio", input)
  if (verdict.boot !== "allowed") {
    const reason = verdict.gates.tos_gate.ok ? verdict.gates.hosting_path.reason : verdict.gates.tos_gate.reason
    throw new Error(reason ?? "hosting_path_missing")
  }
  return root
}

const buildArgs = (plan: Omit<FactorioPlan, "args">, port: number, hasSave: boolean): string[] => [
  "--config", plan.configPath,
  "--server-settings", plan.settingsPath,
  "--console-log", plan.consoleLogPath,
  "--server-id", plan.serverIdPath,
  "--bind", `127.0.0.1:${port}`,
  "--port", String(port),
  ...(hasSave ? ["--start-server", plan.savePath] : ["--start-server-load-scenario", "base/freeplay"]),
]

const nonEmptyFile = (path: string): boolean => {
  try {
    const st = statSync(path)
    return st.isFile() && st.size > 0
  } catch {
    return false
  }
}

export function prepareFactorio(input: FactorioLaunchInput): FactorioPlan {
  const root = gate(input)
  mkdirSync(root, { recursive: true })
  mkdirSync(join(root, "saves"), { recursive: true })
  const configPath = join(root, "config.ini")
  const settingsPath = join(root, "server-settings.json")
  const consoleLogPath = join(root, "console.log")
  const serverIdPath = join(root, "server-id.json")
  const savePath = join(root, "saves", "private-base.zip")
  writeFileSync(configPath, `[path]\nread-data=__PATH__executable__/../../data\nwrite-data=${root}\n`)
  writeFileSync(settingsPath, SETTINGS)
  const base: Omit<FactorioPlan, "args"> = { directory: root, savePath, configPath, settingsPath, consoleLogPath, serverIdPath }
  return { ...base, args: buildArgs(base, input.port, nonEmptyFile(savePath)) }
}

type SessionState = {
  child: ChildProcess
  output: string
  exited: boolean
}

export class FactorioSession {
  #phase: FactorioPhase = "starting"
  #state: SessionState
  #input: FactorioLaunchInput
  readonly port: number
  readonly directory: string
  readonly savePath: string
  readonly configPath: string
  readonly settingsPath: string
  readonly consoleLogPath: string
  readonly serverIdPath: string

  constructor(input: FactorioLaunchInput, plan: FactorioPlan) {
    this.#input = input
    this.port = input.port
    this.directory = plan.directory
    this.savePath = plan.savePath
    this.configPath = plan.configPath
    this.settingsPath = plan.settingsPath
    this.consoleLogPath = plan.consoleLogPath
    this.serverIdPath = plan.serverIdPath
    this.#state = this.#spawn()
  }

  get phase(): FactorioPhase { return this.#phase }

  #spawn(): SessionState {
    const base: Omit<FactorioPlan, "args"> = {
      directory: this.directory, savePath: this.savePath, configPath: this.configPath,
      settingsPath: this.settingsPath, consoleLogPath: this.consoleLogPath, serverIdPath: this.serverIdPath,
    }
    const args = buildArgs(base, this.port, nonEmptyFile(this.savePath))
    const child = spawn(this.#input.binaryPath, args, {
      cwd: this.directory,
      stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV ?? "" },
    })
    const state: SessionState = { child, output: "", exited: false }
    const onData = (chunk: Buffer): void => { state.output += chunk.toString("utf8") }
    child.stdout?.on("data", onData)
    child.stderr?.on("data", onData)
        child.on("error", () => { state.exited = true })
    child.stdin?.on("error", () => { void state })
    child.on("exit", () => { state.exited = true })
    return state
  }

  #consoleOutput(): string {
    try {
      return readFileSync(this.consoleLogPath, "utf8")
    } catch {
      return ""
    }
  }

  #socketStatus(): "ok" | "none" | "bad" {
    const pid = this.#state.child.pid
    if (pid === undefined) return "bad"
    const inodes = new Set<string>()
    try {
      for (const fd of readdirSync(`/proc/${pid}/fd`)) {
        try {
          const link = readlinkSync(`/proc/${pid}/fd/${fd}`)
          const m = /^socket:\[(\d+)\]$/.exec(link)
          if (m?.[1]) inodes.add(m[1])
        } catch {
          continue
        }
      }
    } catch {
      return "bad"
    }
    if (inodes.size === 0) return "none"
    let matched = false
    try {
      for (const line of readFileSync("/proc/net/udp6", "utf8").split("\n").slice(1)) {
        const fields = line.trim().split(/\s+/)
                const inode6 = fields[9]
        if (inode6 !== undefined && inodes.has(inode6)) return "bad"
      }
    } catch {
      return "bad"
    }
    for (const line of readFileSync("/proc/net/udp", "utf8").split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/)
      const inode = fields[9]
      const local = fields[1]
      if (fields.length < 10 || inode === undefined || local === undefined || !inodes.has(inode)) continue
      const [addr, portHex] = local.split(":")
      if (addr === undefined || portHex === undefined) continue
      if (addr.toUpperCase() !== "0100007F") return "bad"
      if (parseInt(portHex, 16) === this.port) matched = true
    }
    return matched ? "ok" : "none"
  }

  async ready(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      if (this.#state.exited) {
        this.#phase = "failed"
        throw new Error("factorio exited before ready")
      }
      const hasLine = this.#state.output.includes(READY_LINE) || this.#consoleOutput().includes(READY_LINE)
      const sock = this.#socketStatus()
      if (sock === "bad") {
        this.#phase = "failed"
        this.#kill()
        throw new Error("factorio was not ready")
      }
      if (hasLine && sock === "ok") {
        this.#phase = "ready"
        return
      }
      if (Date.now() >= deadline) {
        this.#phase = "failed"
        this.#kill()
        throw new Error("factorio was not ready")
      }
      await sleep(POLL_MS)
    }
  }

  #kill(): void {
    try { this.#state.child.kill("SIGKILL") } catch (error) { void error }
  }

  async save(): Promise<void> {
    if (this.#phase !== "ready") throw new Error("factorio is not ready")
    this.#phase = "saving"
    this.#state.child.stdin?.write("/save private-base\n")
    const deadline = Date.now() + SAVE_TIMEOUT_MS
    while (!nonEmptyFile(this.savePath)) {
      if (Date.now() >= deadline) throw new Error("factorio save was not written")
      await sleep(POLL_MS)
    }
    this.#phase = "ready"
  }

  async restart(): Promise<void> {
    if (this.#phase !== "ready" || !nonEmptyFile(this.savePath)) throw new Error("factorio is not ready")
    this.#phase = "stopping"
    this.#state.child.stdin?.write("/quit\n")
    const deadline = Date.now() + STOP_GRACE_MS
    while (!this.#state.exited && Date.now() < deadline) await sleep(POLL_MS)
    if (!this.#state.exited) {
      try { this.#state.child.kill("SIGTERM") } catch (error) { void error }
      const force = Date.now() + STOP_GRACE_MS
      while (!this.#state.exited && Date.now() < force) await sleep(POLL_MS)
      if (!this.#state.exited) {
        this.#kill()
        const reap = Date.now() + STOP_FORCE_MS
        while (!this.#state.exited && Date.now() < reap) await sleep(POLL_MS)
      }
    }
    this.#phase = "stopped"
    this.#state = this.#spawn()
    this.#phase = "starting"
  }

  async stop(): Promise<void> {
    if (this.#phase === "stopped") return
    this.#phase = "stopping"
    const child = this.#state.child
    if (child.stdin && !child.stdin.destroyed && !this.#state.exited) child.stdin.write("/quit\n")
    const deadline = Date.now() + STOP_GRACE_MS
    while (!this.#state.exited && Date.now() < deadline) await sleep(POLL_MS)
    if (!this.#state.exited) {
      try { child.kill("SIGTERM") } catch (error) { void error }
      const force = Date.now() + STOP_GRACE_MS
      while (!this.#state.exited && Date.now() < force) await sleep(POLL_MS)
      if (!this.#state.exited) {
        this.#kill()
        const reap = Date.now() + STOP_FORCE_MS
        while (!this.#state.exited && Date.now() < reap) await sleep(POLL_MS)
      }
    }
    this.#phase = "stopped"
  }
}

export function launchFactorio(input: FactorioLaunchInput): FactorioSession {
  return new FactorioSession(input, prepareFactorio(input))
}
