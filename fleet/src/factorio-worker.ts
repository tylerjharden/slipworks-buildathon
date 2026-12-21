import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { judgeTitle } from "./hosted.ts";
import { isPrivateIpv4, launchFactorio } from "./factorio.ts";
import type { FactorioSession } from "./factorio.ts";
import { mintServerId, passwordSchema } from "../../contracts/src/primitives.ts";

export type JoinVerdict =
  | { kind: "denied"; real: false }
  | { kind: "fixture"; real: false }
  | { kind: "compatible"; real: true };

type OperatorConfig = {
  binaryPath: string;
  operatorAuthorized: true;
  repoRoot: string;
  worldRoot: string;
  port: number;
  bind: string;
  gamePassword: string;
  listing: false;
};

type WorkerPhase = "idle" | "ready" | "stopped" | "failed";

const JOIN_MARKERS = ["fixture-denied", "fixture-join", "adding peer("] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function loadOperatorConfig(value: unknown): OperatorConfig {
  if (!isRecord(value)) {
    throw new Error("operator_config_missing");
  }
  if (value.listing !== false) {
    throw new Error("listing_refused");
  }
  if (typeof value.bind !== "string" || !isPrivateIpv4(value.bind)) {
    throw new Error("bind_not_private");
  }
  if (typeof value.gamePassword !== "string" || !passwordSchema.safeParse(value.gamePassword).success) {
    throw new Error("auth_missing");
  }
  const port = value.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 30200 || port > 30211) {
    throw new Error("port is outside the hosted range");
  }
  const repoRoot = value.repoRoot;
  const worldRoot = value.worldRoot;
  if (typeof repoRoot !== "string" || typeof worldRoot !== "string" || !isAbsolute(worldRoot)) {
    throw new Error("world_path_inside_repo");
  }
  const rel = relative(resolve(repoRoot), resolve(worldRoot));
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
    throw new Error("world_path_inside_repo");
  }
  const binaryPath = value.binaryPath;
  if (typeof binaryPath !== "string") {
    throw new Error("hosting_path_missing");
  }
  const verdict = judgeTitle("factorio", { binaryPath, operatorAuthorized: value.operatorAuthorized === true, repoRoot });
  if (verdict.boot !== "allowed") {
    if (verdict.gates.tos_gate.ok === false) {
      throw new Error(verdict.gates.tos_gate.reason);
    }
    throw new Error(verdict.gates.hosting_path.reason ?? "hosting_path_missing");
  }
  return {
    binaryPath,
    operatorAuthorized: true,
    repoRoot,
    worldRoot,
    port,
    bind: value.bind,
    gamePassword: value.gamePassword,
    listing: false,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, ms);
  });
}

export class FactorioWorker {
  readonly #config: OperatorConfig;
  readonly #id: string;
  #session: FactorioSession | undefined;
  #realJoins = 0;
  #phase: WorkerPhase = "idle";

  constructor(value: unknown) {
    this.#config = loadOperatorConfig(value);
    this.#id = mintServerId();
  }

  get serverId(): string {
    return this.#id;
  }

  get realJoins(): number {
    return this.#realJoins;
  }

  get phase(): WorkerPhase {
    return this.#phase;
  }

  get port(): number {
    return this.#config.port;
  }

  get directory(): string {
    return this.#config.worldRoot;
  }

  async provision(timeoutMs: number): Promise<void> {
    if (this.#phase !== "idle") {
      throw new Error("factorio worker is already provisioned");
    }
    try {
      const session = await launchFactorio({
        binaryPath: this.#config.binaryPath,
        operatorAuthorized: true,
        repoRoot: this.#config.repoRoot,
        port: this.#config.port,
        root: this.#config.worldRoot,
        bind: this.#config.bind,
        gamePassword: this.#config.gamePassword,
      });
      this.#session = session;
      await session.ready(timeoutMs);
      this.#phase = "ready";
    } catch (error) {
      this.#phase = "failed";
      throw error;
    }
  }

  async confirmJoin(timeoutMs: number): Promise<JoinVerdict> {
    if (this.#phase !== "ready" || !this.#session) {
      throw new Error("factorio is not ready");
    }
    const deadline = Date.now() + timeoutMs;
    let latest: (typeof JOIN_MARKERS)[number] | undefined;
    for (;;) {
      const text = this.#session.transcript();
      for (const line of text.split("\n")) {
        for (const marker of JOIN_MARKERS) {
          if (line.includes(marker)) {
            latest = marker;
          }
        }
      }
      if (latest === "fixture-join" || latest === "adding peer(") {
        break;
      }
      if (Date.now() > deadline) {
        break;
      }
      await sleep(50);
    }
    if (latest === "fixture-join") {
      return { kind: "fixture", real: false };
    }
    if (latest === "adding peer(") {
      const bytes = readFileSync(this.#config.binaryPath);
      if (
        bytes.byteLength >= 4 &&
        bytes[0] === 0x7f &&
        bytes[1] === 0x45 &&
        bytes[2] === 0x4c &&
        bytes[3] === 0x46
      ) {
        this.#realJoins += 1;
        return { kind: "compatible", real: true };
      }
      return { kind: "fixture", real: false };
    }
    return { kind: "denied", real: false };
  }

  async save(): Promise<void> {
    if (!this.#session) {
      throw new Error("factorio is not ready");
    }
    await this.#session.save();
  }

  async stop(): Promise<void> {
    if (!this.#session) {
      throw new Error("factorio is not ready");
    }
    await this.#session.stop();
    this.#phase = "stopped";
  }

  async restart(timeoutMs: number): Promise<void> {
    if (this.#phase === "ready" && this.#session) {
      await this.#session.restart();
      await this.#session.ready(timeoutMs);
      this.#phase = "ready";
      return;
    }
    if (this.#phase === "stopped") {
      try {
        const session = await launchFactorio({
          binaryPath: this.#config.binaryPath,
          operatorAuthorized: true,
          repoRoot: this.#config.repoRoot,
          port: this.#config.port,
          root: this.#config.worldRoot,
          bind: this.#config.bind,
          gamePassword: this.#config.gamePassword,
        });
        this.#session = session;
        await session.ready(timeoutMs);
        this.#phase = "ready";
      } catch (error) {
        this.#phase = "failed";
        throw error;
      }
      return;
    }
    throw new Error("factorio is not ready");
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0];
  const configPath = args[1];
  if (command !== "check" || typeof configPath !== "string" || args.length !== 2) {
    process.stderr.write("operator config is required\n");
    process.exitCode = 1;
    return;
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
    loadOperatorConfig(parsed);
    process.stdout.write("accepted\n");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
