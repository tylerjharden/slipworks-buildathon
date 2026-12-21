import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, realpathSync, rmSync, statSync } from "node:fs"
import { isAbsolute, join, relative, resolve, sep } from "node:path"

export type HostedTitleId =
  | "minecraft"
  | "valheim"
  | "rust"
  | "ark-survival-evolved"
  | "palworld"
  | "terraria"
  | "project-zomboid"
  | "cs2"
  | "7-days-to-die"
  | "factorio"
  | "satisfactory"
  | "enshrouded"

export type HostedGate = {
  ok: boolean
  reason?: string
}

export type HostedGates = {
  sku_eligible: HostedGate
  commercial: HostedGate
  tos_gate: HostedGate
  hosting_path: HostedGate
}

export type HostedJudgment = {
  id: HostedTitleId
  gates: HostedGates
  boot: "allowed" | "refused"
  commercial: false
}

export type HostedJudgeInput = {
  binaryPath?: string
  operatorAuthorized: boolean
  repoRoot: string
}

export type HostedCommand = {
  binary: string
  args: readonly string[]
  bind: "127.0.0.1"
}

export type HostedSlot = {
  id: string
  port: number
  dir: string
}

export type IsolatedHost = {
  allocate(): Promise<HostedSlot>
  start(id: string, command: HostedCommand): Promise<void>
  stop(id: string): Promise<void>
  release(id: string): Promise<void>
}

export const titleIds: readonly HostedTitleId[] = [
  "minecraft",
  "valheim",
  "rust",
  "ark-survival-evolved",
  "palworld",
  "terraria",
  "project-zomboid",
  "cs2",
  "7-days-to-die",
  "factorio",
  "satisfactory",
  "enshrouded",
]

const STEAM_TOS_REASON =
  "tos_not_accepted: Steam login and the Steam subscriber agreement are not accepted here"

const tosReasons: Record<HostedTitleId, string> = {
  minecraft: "tos_not_accepted: the Mojang EULA is not accepted here and eula.txt is not written",
  valheim: STEAM_TOS_REASON,
  rust: STEAM_TOS_REASON,
  "ark-survival-evolved": STEAM_TOS_REASON,
  palworld: STEAM_TOS_REASON,
  terraria: "tos_not_accepted: no terms are accepted here",
  "project-zomboid": STEAM_TOS_REASON,
  cs2: STEAM_TOS_REASON,
  "7-days-to-die": STEAM_TOS_REASON,
  factorio:
    "tos_not_accepted: downloading or launching Factorio would accept the Wube terms, and this process does not accept them",
  satisfactory: STEAM_TOS_REASON,
  enshrouded: STEAM_TOS_REASON,
}

const FIRST_PORT = 30200
const LAST_PORT = 30211

const FACTORIO_ARGS: readonly string[] = ["--start-server-load-scenario", "base/freeplay", "--bind", "127.0.0.1", "--port"]

function outsideRoot(realPath: string, realRoot: string): boolean {
  const rel = relative(realRoot, realPath)
  if (rel.length === 0) return false
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)
}

function hostingPathGate(binaryPath: string | undefined, repoRoot: string): HostedGate {
  if (typeof binaryPath !== "string" || binaryPath.length === 0) {
    return { ok: false, reason: "hosting_path_missing" }
  }
  if (!isAbsolute(binaryPath)) {
    return { ok: false, reason: "hosting_path_missing" }
  }
  if (!existsSync(binaryPath)) {
    return { ok: false, reason: "hosting_path_missing" }
  }
  let realPath: string
  try {
    realPath = realpathSync(binaryPath)
  } catch {
    return { ok: false, reason: "hosting_path_missing" }
  }
  let regular: boolean
  try {
    regular = statSync(realPath).isFile()
  } catch {
    regular = false
  }
  if (!regular) {
    return { ok: false, reason: "hosting_path_missing" }
  }
  let realRoot: string
  try {
    realRoot = realpathSync(resolve(repoRoot))
  } catch {
    realRoot = resolve(repoRoot)
  }
  if (!outsideRoot(realPath, realRoot) && !outsideRoot(realPath, resolve(repoRoot))) {
    return { ok: false, reason: "hosting_path_missing" }
  }
  return { ok: true }
}

function resolveTitle(id: string): HostedTitleId {
  const found = titleIds.find((title) => title === id)
  if (!found) throw new Error("unknown title id")
  return found
}

export function judgeTitle(id: HostedTitleId, input: HostedJudgeInput): HostedJudgment {
  const title = resolveTitle(id)
  const tosGate: HostedGate = input.operatorAuthorized ? { ok: true } : { ok: false, reason: tosReasons[title] }
  const hostingPath = hostingPathGate(input.binaryPath, input.repoRoot)
  const boot = tosGate.ok && hostingPath.ok ? "allowed" : "refused"
  return {
    id: title,
    gates: {
      sku_eligible: { ok: false, reason: "sku_not_eligible" },
      commercial: { ok: false },
      tos_gate: tosGate,
      hosting_path: hostingPath,
    },
    boot,
    commercial: false,
  }
}

export function factorioCommand(port: number): string[] {
  if (!Number.isInteger(port) || port < FIRST_PORT || port > LAST_PORT) {
    throw new Error("port is outside the hosted range")
  }
  return [...FACTORIO_ARGS, String(port)]
}

function validateCommand(command: HostedCommand): void {
  if (command.bind !== "127.0.0.1") {
    throw new Error("command must bind to 127.0.0.1")
  }
  if (command.args.includes("0.0.0.0")) {
    throw new Error("command must not use 0.0.0.0")
  }
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
  return new Promise((resolveExit) => {
    let settled = false
    const done = (exited: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.removeListener("exit", onExit)
      resolveExit(exited)
    }
    const onExit = (): void => done(true)
    const timer = setTimeout(() => done(false), timeoutMs)
    child.once("exit", onExit)
  })
}

type LiveSlot = HostedSlot & {
  child: ChildProcess | null
}

export function createIsolatedHost(root: string): IsolatedHost {
  const slots = new Map<string, LiveSlot>()
  const usedPorts = new Set<number>()

  function requireSlot(id: string): LiveSlot {
    const slot = slots.get(id)
    if (!slot) throw new Error("unknown slot id")
    return slot
  }

  async function stopSlot(slot: LiveSlot): Promise<void> {
    const child = slot.child
    if (!child) return
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM")
      const exited = await waitForExit(child, 3_000)
      if (!exited && child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL")
        await waitForExit(child, 3_000)
      }
    }
    slot.child = null
  }

  return {
    async allocate() {
      let port: number | null = null
      for (let candidate = FIRST_PORT; candidate <= LAST_PORT; candidate += 1) {
        if (!usedPorts.has(candidate)) {
          port = candidate
          break
        }
      }
      if (port === null) throw new Error("pool is full")
      const id = `slot-${port}`
      const dir = join(root, id)
      usedPorts.add(port)
      try {
        mkdirSync(dir, { recursive: true })
      } catch (error) {
        usedPorts.delete(port)
        throw error
      }
      const slot: LiveSlot = { id, port, dir, child: null }
      slots.set(id, slot)
      return { id, port, dir }
    },

    async start(id, command) {
      const slot = requireSlot(id)
      validateCommand(command)
      if (slot.child && slot.child.exitCode === null && slot.child.signalCode === null) return
      const env: Record<string, string> = {
        PATH: process.env.PATH ?? "",
        NODE_ENV: process.env.NODE_ENV ?? "",
        HOST_PORT: String(slot.port),
      }
      const child = spawn(command.binary, [...command.args], {
        cwd: slot.dir,
        stdio: "ignore",
        env,
      })
      slot.child = child
      child.once("exit", () => {
        if (slot.child === child) slot.child = null
      })
    },

    async stop(id) {
      const slot = requireSlot(id)
      await stopSlot(slot)
    },

    async release(id) {
      const slot = requireSlot(id)
      slots.delete(id)
      try {
        await stopSlot(slot)
      } finally {
        rmSync(slot.dir, { recursive: true, force: true })
        usedPorts.delete(slot.port)
      }
    },
  }
}
