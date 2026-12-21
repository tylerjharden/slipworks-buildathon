import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { gateNameSchema } from "../../contracts/src/catalog.ts";
import { serverIdSchema } from "../../contracts/src/primitives.ts";
import { judgeTitle } from "../src/hosted.ts";
import { FactorioWorker, loadOperatorConfig } from "../src/factorio-worker.ts";

const repoRoot = mkdtempSync(join(tmpdir(), "factorio-worker-"));
const binaryRoot = mkdtempSync(join(tmpdir(), "factorio-worker-"));
const workers: FactorioWorker[] = [];

after(async () => {
  for (const worker of workers) {
    if (worker.phase === "ready") {
      await worker.stop();
    }
  }
  rmSync(repoRoot, { recursive: true, force: true });
  rmSync(binaryRoot, { recursive: true, force: true });
});

function writeStandIn(name: string, mode: "fixture" | "peer" | "exit"): string {
  const path = join(binaryRoot, name);
  if (mode === "exit") {
    writeFileSync(path, "#!/usr/bin/env node\nprocess.exit(0);\n");
    chmodSync(path, 0o755);
    return path;
  }
  const matchLine = mode === "peer" ? "adding peer(1)\\n" : "fixture-join\\n";
  const source = `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const { createSocket } = require("node:dgram");
const { join } = require("node:path");
const args = process.argv.slice(2);
const cwd = process.cwd();
writeFileSync(join(cwd, "spawned.txt"), "1");
writeFileSync(join(cwd, "pid.txt"), String(process.pid));
appendFileSync(join(cwd, "argv-log.jsonl"), JSON.stringify(args) + "\\n");
const settings = JSON.parse(readFileSync(join(cwd, "server-settings.json"), "utf8"));
const bindArg = args[args.indexOf("--bind") + 1];
const host = bindArg.slice(0, bindArg.lastIndexOf(":"));
const port = Number(args[args.indexOf("--port") + 1]);
const socket = createSocket("udp4");
socket.on("message", (msg) => {
  if (msg.toString() === settings.game_password) {
    process.stdout.write("${matchLine}");
  } else {
    process.stdout.write("fixture-denied\\n");
  }
});
socket.bind(port, host);
process.stdout.write("changing state from(CreatingGame) to(InGame)\\n");
process.stdin.on("data", (chunk) => {
  const text = chunk.toString();
  if (text.includes("/save private-base")) {
    writeFileSync(join(cwd, "saves", "private-base.zip"), "stand-in");
  }
  if (text.includes("/quit")) {
    writeFileSync(join(cwd, "quit.txt"), "quit\\n");
    process.exit(0);
  }
});
`;
  writeFileSync(path, source);
  chmodSync(path, 0o755);
  return path;
}

function validConfig(port: number, password: string, binaryPath: string, worldName: string): Record<string, unknown> {
  return {
    operatorAuthorized: true,
    listing: false,
    bind: "127.0.0.1",
    port,
    gamePassword: password,
    repoRoot,
    worldRoot: join(binaryRoot, worldName),
    binaryPath,
  };
}

function sendUdp(port: number, message: string): Promise<void> {
  return new Promise((done, fail) => {
    const socket = createSocket("udp4");
    socket.send(Buffer.from(message), port, "127.0.0.1", (error) => {
      socket.close();
      if (error) {
        fail(error);
      } else {
        done();
      }
    });
  });
}

function readTranscriptLines(pid: number): string[] {
  const links: string[] = [];
  for (const fd of readdirSync(`/proc/${pid}/fd`)) {
    try {
      links.push(readlinkSync(`/proc/${pid}/fd/${fd}`));
    } catch {
      continue;
    }
  }
  return links;
}

test("operator config fails closed before a process exists", () => {
  assert.throws(() => loadOperatorConfig(undefined), /operator_config_missing/);

  const standIn = writeStandIn("stand-in-fixture.js", "fixture");
  const base = validConfig(30208, "fixture-secret", standIn, "world-fail-closed");

  const listing = { ...base, listing: true, gamePassword: "hidden-secret" };
  assert.throws(
    () => loadOperatorConfig(listing),
    (error: unknown) => {
      assert.match(String(error), /listing_refused/);
      assert.ok(!String(error).includes("hidden-secret"));
      return true;
    },
  );

  for (const bind of ["0.0.0.0", "8.8.8.8", "::1"]) {
    assert.throws(() => loadOperatorConfig({ ...base, bind }), /bind_not_private/);
  }

  assert.throws(() => loadOperatorConfig({ ...base, gamePassword: "" }), /auth_missing/);

  const unauthorized = { ...base, operatorAuthorized: false };
  assert.throws(() => loadOperatorConfig(unauthorized), /Wube/);
  assert.ok(!existsSync(String(base.worldRoot)));
  assert.ok(!existsSync(join(String(base.worldRoot), "spawned.txt")));

  assert.throws(() => loadOperatorConfig({ ...base, port: 80 }), /port is outside the hosted range/);

  assert.throws(
    () => loadOperatorConfig({ ...base, worldRoot: join(repoRoot, "world-inside") }),
    /world_path_inside_repo/,
  );

  const binaryInsideRepo = join(repoRoot, "binary-inside.js");
  assert.throws(
    () => loadOperatorConfig({ ...base, binaryPath: binaryInsideRepo }),
    /hosting_path_missing/,
  );

  assert.throws(
    () => loadOperatorConfig({ ...base, binaryPath: join(binaryRoot, "missing-binary.js") }),
    /hosting_path_missing/,
  );

  assert.deepEqual(gateNameSchema.options, ["source", "shape", "sale"]);
  const gate = judgeTitle("factorio", { binaryPath: standIn, operatorAuthorized: true, repoRoot });
  assert.equal(gate.commercial, false);
  assert.equal(gate.gates.sku_eligible.ok, false);

  const parsed = loadOperatorConfig(base);
  assert.equal(parsed.operatorAuthorized, true);
  assert.equal(parsed.listing, false);
  assert.equal(parsed.bind, "127.0.0.1");
  assert.equal(parsed.port, 30208);
  assert.equal(parsed.gamePassword, "fixture-secret");
  assert.ok(!existsSync(parsed.worldRoot));
});

test("check command does not spawn", () => {
  const workerFile = fileURLToPath(new URL("../src/factorio-worker.ts", import.meta.url));

  const missing = spawnSync(process.execPath, [workerFile], { encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.match(String(missing.stderr), /operator config is required/);

  const checkRoot = mkdtempSync(join(tmpdir(), "factorio-worker-check-"));
  try {
    const standIn = writeStandIn("stand-in-check.js", "fixture");
    const worldRoot = join(checkRoot, "world-absent");
    const config = validConfig(30208, "fixture-secret", standIn, "world-absent");
    config.worldRoot = worldRoot;
    const configPath = join(checkRoot, "config.json");
    writeFileSync(configPath, JSON.stringify(config));

    const accepted = spawnSync(process.execPath, [workerFile, "check", configPath], { encoding: "utf8" });
    assert.equal(accepted.status, 0);
    assert.ok(String(accepted.stdout).includes("accepted"));
    assert.ok(!existsSync(worldRoot));
    assert.ok(!existsSync(join(worldRoot, "spawned.txt")));

    writeFileSync(configPath, JSON.stringify({ ...config, listing: true, gamePassword: "hidden-secret" }));
    const refused = spawnSync(process.execPath, [workerFile, "check", configPath], { encoding: "utf8" });
    assert.equal(refused.status, 1);
    assert.ok(String(refused.stderr).includes("listing_refused"));
    assert.ok(!String(refused.stderr).includes("hidden-secret"));
  } finally {
    rmSync(checkRoot, { recursive: true, force: true });
  }
});

test("fixture orchestration is not a compatible join", async () => {
  const standIn = writeStandIn("stand-in-main.js", "fixture");
  const config = validConfig(30208, "fixture-secret", standIn, "world-main");
  const worker = new FactorioWorker(config);
  workers.push(worker);

  await worker.provision(3000);
  assert.equal(worker.phase, "ready");
  assert.equal(worker.realJoins, 0);

  const pid = Number(readFileSync(join(String(config.worldRoot), "pid.txt"), "utf8"));
  const inodes = new Set<string>();
  for (const line of readTranscriptLines(pid)) {
    const match = line.match(/socket:\[(\d+)\]/);
    if (match && match[1] !== undefined) {
      inodes.add(match[1]);
    }
  }

  const udpLines = readFileSync("/proc/net/udp", "utf8").trim().split("\n").slice(1);
  const udp6Lines = readFileSync("/proc/net/udp6", "utf8").trim().split("\n").slice(1);
  const matchingUdp = udpLines.filter((line) => {
    const fields = line.trim().split(/\s+/);
    const local = fields[1];
    if (local === undefined) {
      return false;
    }
    return local.toUpperCase() === "0100007F:" + (30208).toString(16).toUpperCase() && fields[9] !== undefined && inodes.has(fields[9]);
  });
  assert.equal(matchingUdp.length, 1);
  const matchingUdp6 = udp6Lines.filter((line) => {
    const fields = line.trim().split(/\s+/);
    return fields[9] !== undefined && inodes.has(fields[9]);
  });
  assert.equal(matchingUdp6.length, 0);

  const settings = JSON.parse(readFileSync(join(String(config.worldRoot), "server-settings.json"), "utf8"));
  assert.equal(settings.visibility.public, false);
  assert.equal(settings.visibility.lan, false);
  assert.equal(settings.game_password, "fixture-secret");

  await sendUdp(30208, "nope");
  assert.deepEqual(await worker.confirmJoin(1500), { kind: "denied", real: false });

  await sendUdp(30208, "fixture-secret");
  assert.deepEqual(await worker.confirmJoin(1500), { kind: "fixture", real: false });
  assert.equal(worker.realJoins, 0);

  await worker.save();
  const zipPath = join(String(config.worldRoot), "saves", "private-base.zip");
  assert.ok(statSync(zipPath).size > 0);

  await worker.stop();
  assert.ok(existsSync(join(String(config.worldRoot), "quit.txt")));
  assert.ok(existsSync(zipPath));
  assert.equal(worker.phase, "stopped");
  assert.throws(() => process.kill(pid, 0));

  const id = worker.serverId;
  await worker.restart(3000);
  assert.equal(worker.phase, "ready");
  assert.equal(worker.serverId, id);
  assert.equal(serverIdSchema.safeParse(id).success, true);
  assert.equal(worker.realJoins, 0);

  const argvLines = readFileSync(join(String(config.worldRoot), "argv-log.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as string[]);
  const second = argvLines[1];
  assert.ok(second !== undefined);
  assert.ok(second.includes("--start-server"));
  assert.ok(second.some((arg) => arg.endsWith("private-base.zip")));

  await worker.stop();

  const exitStandIn = writeStandIn("stand-in-exit.js", "exit");
  const exitWorker = new FactorioWorker(validConfig(30208, "fixture-secret", exitStandIn, "world-main"));
  workers.push(exitWorker);
  await assert.rejects(exitWorker.provision(1000), /factorio exited before ready/);
  assert.equal(exitWorker.realJoins, 0);
});

test("workers are isolated and a peer log line is still a fixture", async () => {
  const standInA = writeStandIn("stand-in-a.js", "fixture");
  const standInB = writeStandIn("stand-in-b.js", "fixture");
  const configA = validConfig(30209, "fixture-secret-a", standInA, "world-a");
  const configB = validConfig(30210, "fixture-secret-b", standInB, "world-b");
  const workerA = new FactorioWorker(configA);
  const workerB = new FactorioWorker(configB);
  workers.push(workerA, workerB);

  await workerA.provision(3000);
  await workerB.provision(3000);

  assert.notEqual(workerA.serverId, workerB.serverId);
  assert.equal(serverIdSchema.safeParse(workerA.serverId).success, true);
  assert.equal(serverIdSchema.safeParse(workerB.serverId).success, true);

  await sendUdp(30210, "fixture-secret-a");
  assert.deepEqual(await workerB.confirmJoin(1500), { kind: "denied", real: false });

  assert.notEqual(workerB.directory, workerA.directory);
  assert.ok(!existsSync(join(workerB.directory, "saves", "private-base.zip")));
  const settingsB = JSON.parse(readFileSync(join(workerB.directory, "server-settings.json"), "utf8"));
  assert.equal(settingsB.game_password, "fixture-secret-b");

  const peerStandIn = writeStandIn("stand-in-peer.js", "peer");
  const peerWorker = new FactorioWorker(validConfig(30211, "fixture-secret", peerStandIn, "world-peer"));
  workers.push(peerWorker);
  await peerWorker.provision(3000);

  await sendUdp(30211, "fixture-secret");
  const verdict = await peerWorker.confirmJoin(1500);
  assert.deepEqual(verdict, { kind: "fixture", real: false });
  assert.equal(peerWorker.realJoins, 0);
  assert.notEqual(verdict.kind, "compatible");

  await workerA.stop();
  await workerB.stop();
  await peerWorker.stop();
});
