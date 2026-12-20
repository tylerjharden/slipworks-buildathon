import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import {
  allocationSchema,
  errorSchema,
  eventSchema,
  healthSchema,
  mintCatalogId,
  mintHoldId,
  mintMemberId,
  mintPaymentId,
  mintServerId,
  mintTenantId,
  mintToken,
  serverSchema,
  type Allocation,
  type Server,
} from "@slipworks/contracts"
import { defaultSoldStub, stubCatalogId } from "../src/catalog.ts"
import { hostSlotSchema, type GameHost, type WorldFile } from "../src/host.ts"
import { containerName, NamespaceFull, networkName, PortLedger, portInNamespace, rangeFor } from "../src/ports.ts"
import { startFleet } from "../src/server.ts"
import { createYardHost } from "../src/yard-host.ts"

type Identity = { token: string; tenantId: string; memberId: string; kind: "player" | "studio" }
type FleetHandle = { url: string; dataDir: string }
type Reply = { status: number; body: unknown }

function identity(kind: Identity["kind"]): Identity {
  return { token: mintToken(), tenantId: mintTenantId(), memberId: mintMemberId(), kind }
}

function endsLater(): string {
  return new Date(Date.now() + 3_600_000).toISOString()
}

function bootBody(pool: "A" | "B", players = 4, holdId = mintHoldId()) {
  return {
    intent: "boot" as const,
    hold_id: holdId,
    catalog_entry_id: stubCatalogId(),
    pool,
    payment_id: mintPaymentId(),
    players,
    ends_at: endsLater(),
  }
}

function parseJson(text: string): unknown {
  return JSON.parse(text)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

async function call(url: string, path: string, init?: RequestInit): Promise<Reply> {
  const response = await fetch(`${url}${path}`, init)
  const text = await response.text()
  return { status: response.status, body: text.length === 0 ? null : parseJson(text) }
}

function post(url: string, path: string, token: string | undefined, body: unknown, key?: string): Promise<Reply> {
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (token) headers.authorization = `Bearer ${token}`
  if (key) headers["idempotency-key"] = key
  return call(url, path, { method: "POST", headers, body: JSON.stringify(body) })
}

function memoryHost(hooks?: { pull?: () => Promise<void>; health?: () => Promise<void> }): {
  host: GameHost
  worlds: WorldFile[]
  allocations: number
  starts: number
} {
  const ports = new PortLedger()
  const worlds: WorldFile[] = []
  const allocations = { count: 0 }
  const starts = { count: 0 }
  const host: GameHost = {
    restore(slots) {
      for (const slot of slots) ports.hold(slot.fleet, slot.pool, slot.port)
    },
    async allocate(input) {
      allocations.count += 1
      const port = ports.claim(input.fleet, input.pool)
      return hostSlotSchema.parse({
        server_id: input.server_id,
        fleet: input.fleet,
        pool: input.pool,
        name: containerName(input.fleet, input.pool, port),
        port,
        world_dir: input.world_dir,
      })
    },
    async release(slot) {
      ports.free(slot.fleet, slot.pool, slot.port)
    },
    async ingress(slot) {
      return `127.0.0.1:${slot.port}`
    },
    async pullImage() {
      if (hooks?.pull) await hooks.pull()
    },
    async writeWorld(_slot, world) {
      worlds.push({ server_id: world.server_id, players: world.players })
    },
    async start() {
      starts.count += 1
    },
    async health() {
      if (hooks?.health) await hooks.health()
    },
    async reap() {
      return undefined
    },
  }
  return {
    host,
    worlds,
    get allocations() {
      return allocations.count
    },
    get starts() {
      return starts.count
    },
  }
}

async function withFleet(
  host: GameHost | undefined,
  sessions: Identity[],
  fn: (fleet: FleetHandle) => Promise<void>,
): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "slipworks-fleet-"))
  const fleet = await startFleet({ dataDir, port: 0, host, sessions, sold: defaultSoldStub() })
  try {
    await fn({ url: fleet.url, dataDir })
  } finally {
    await fleet.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
}

function eventsOf(dataDir: string): unknown[] {
  const text = readFileSync(join(dataDir, "events.jsonl"), "utf8")
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => eventSchema.parse(parseJson(line)))
}

function allocationsOnDisk(dataDir: string): Allocation[] {
  const parsed = parseJson(readFileSync(join(dataDir, "state.json"), "utf8"))
  if (!isRecord(parsed) || !Array.isArray(parsed.allocations)) return []
  return parsed.allocations.map((item) => allocationSchema.parse(item))
}

function serverIdOnDisk(dataDir: string): string | null {
  try {
    const parsed = parseJson(readFileSync(join(dataDir, "state.json"), "utf8"))
    if (!isRecord(parsed) || !Array.isArray(parsed.servers)) return null
    const first = parsed.servers[0]
    if (!isRecord(first) || typeof first.id !== "string") return null
    return first.id
  } catch {
    return null
  }
}

async function ownedServer(fleet: FleetHandle, token: string, serverId: string): Promise<Server> {
  const response = await call(fleet.url, `/v1/servers/${serverId}`, { headers: { authorization: `Bearer ${token}` } })
  assert.equal(response.status, 200)
  return serverSchema.parse(response.body)
}

function docker(args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("docker", [...args], { timeout: 60_000, maxBuffer: 1_000_000 }, (error, stdout, stderr) => {
      if (error) {
        const detail = stderr.trim().length > 0 ? stderr.trim() : error.message
        reject(new Error(detail))
        return
      }
      resolve(stdout)
    })
  })
}

async function removeSlipworksContainers(): Promise<void> {
  const listed = await docker(["ps", "-aq", "--filter", "name=slipworks-"])
  const ids = listed.split("\n").map((line) => line.trim()).filter((line) => line.length > 0)
  if (ids.length > 0) await docker(["rm", "-f", ...ids])
}

test("port ranges stay inside their fleet and pool", () => {
  const spans = [
    rangeFor("yard", "A"),
    rangeFor("yard", "B"),
    rangeFor("stage", "A"),
    rangeFor("stage", "B"),
  ] as const
  for (let index = 0; index < spans.length; index += 1) {
    const left = spans[index]
    if (!left) continue
    for (let next = index + 1; next < spans.length; next += 1) {
      const right = spans[next]
      if (!right) continue
      assert.equal(left[0] <= right[1] && right[0] <= left[1], false)
    }
  }
  const ledger = new PortLedger()
  const yard = ledger.claim("yard", "A")
  const stage = ledger.claim("stage", "A")
  assert.equal(yard, 30000)
  assert.equal(stage, 30100)
  assert.equal(portInNamespace("yard", "A", yard), true)
  assert.equal(portInNamespace("stage", "A", yard), false)
  ledger.free("yard", "A", yard)
  assert.equal(ledger.claim("yard", "A"), yard)
  assert.equal(containerName("yard", "A", yard), "slipworks-yard-a-30000")
  assert.equal(networkName("yard"), "slipworks-yard")
  assert.equal(networkName("stage"), "slipworks-stage")
  const full = new PortLedger()
  for (let count = 0; count < 32; count += 1) full.claim("yard", "B")
  assert.throws(() => full.claim("yard", "B"), NamespaceFull)
  assert.equal(full.claim("stage", "B"), 30132)
})

test("yard host keeps allocate, release, and ingress apart", async () => {
  const seen: { path: string; body: unknown; authorization: string }[] = []
  const serverId = mintServerId()
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    const path = url.replace("http://yard.example", "")
    const header = new Headers(init?.headers).get("authorization") ?? ""
    const body = typeof init?.body === "string" ? parseJson(init.body) : null
    seen.push({ path, body, authorization: header })
    if (path === "/release") return new Response("", { status: 404 })
    if (path === "/allocate") return Response.json({ name: "box-1", port: 30000 })
    if (path === "/ingress") return Response.json({ join_address: "127.0.0.1:30000" })
    if (path === "/health") return Response.json({ ok: true })
    return Response.json({})
  }
  const host = createYardHost({ baseUrl: "http://yard.example", token: "yard-host-test", fetchImpl })
  const slot = await host.allocate({ server_id: serverId, fleet: "yard", pool: "A", world_dir: "/tmp/world" })
  assert.equal(slot.port, 30000)
  assert.equal(await host.ingress(slot), "127.0.0.1:30000")
  await host.release(slot)
  await host.writeWorld(slot, { server_id: serverId, players: 4 })
  const allocate = seen.find((item) => item.path === "/allocate")
  const world = seen.find((item) => item.path === "/world")
  assert.equal(allocate?.authorization, "Bearer yard-host-test")
  assert.deepEqual(allocate?.body, { fleet: "yard", pool: "A", server_id: serverId })
  assert.deepEqual(world?.body, { name: "box-1", server_id: serverId, players: 4 })
  const outside = createYardHost({
    baseUrl: "http://yard.example",
    token: "yard-host-test",
    fetchImpl: async () => Response.json({ name: "box-2", port: 30100 }),
  })
  await assert.rejects(
    () => outside.allocate({ server_id: serverId, fleet: "yard", pool: "A", world_dir: "/tmp/world" }),
    /outside the fleet/,
  )
})

test("fleet API boots, isolates tenants, and releases twice", async () => {
  const player = identity("player")
  const studio = identity("studio")
  const stranger = identity("player")
  let healthCalls = 0
  const memory = memoryHost({
    health: async () => {
      healthCalls += 1
      if (healthCalls === 1) throw new Error("not ready")
    },
  })
  await withFleet(memory.host, [player, studio, stranger], async (fleet) => {
    const missing = await post(fleet.url, "/v1/allocations", undefined, bootBody("A"))
    assert.equal(missing.status, 401)
    assert.equal(errorSchema.parse(missing.body).error.code, "unauthorized")

    const unsold = await post(fleet.url, "/v1/allocations", player.token, { ...bootBody("A"), catalog_entry_id: mintCatalogId() })
    assert.equal(unsold.status, 409)
    assert.equal(errorSchema.parse(unsold.body).error.code, "catalog_not_sellable")

    const crowded = await post(fleet.url, "/v1/allocations", player.token, bootBody("A", 9))
    assert.equal(crowded.status, 400)

    const ended = await post(fleet.url, "/v1/allocations", player.token, { ...bootBody("A"), ends_at: "2020-01-01T00:00:00.000Z" })
    assert.equal(ended.status, 400)

    const shapeless = await post(fleet.url, "/v1/allocations", player.token, {
      intent: "boot",
      hold_id: mintHoldId(),
      catalog_entry_id: stubCatalogId(),
      pool: "A",
    })
    assert.equal(shapeless.status, 400)
    assert.equal(memory.allocations, 0)

    const holdId = mintHoldId()
    const reserved = await post(fleet.url, "/v1/allocations", player.token, {
      intent: "reserve",
      hold_id: holdId,
      catalog_entry_id: stubCatalogId(),
      pool: "A",
    })
    const reservedBody = allocationSchema.parse(reserved.body)
    assert.equal(reservedBody.state, "reserved")

    const retryBody = { ...bootBody("A", 4, holdId), hold_id: holdId }
    const failed = await post(fleet.url, "/v1/allocations", player.token, retryBody, "retry-boot")
    assert.equal(failed.status, 200)
    const failedAllocation = allocationSchema.parse(failed.body)
    assert.equal(failedAllocation.id, reservedBody.id)
    assert.equal(failedAllocation.state, "booting")
    if (failedAllocation.state !== "booting") return
    const failedServer = await ownedServer(fleet, player.token, failedAllocation.server_id)
    assert.equal(failedServer.phase, "failed")
    if (failedServer.phase !== "failed") return
    assert.equal(failedServer.failure.step, "health_check")

    const again = await post(fleet.url, "/v1/allocations", player.token, retryBody, "retry-boot")
    const booted = allocationSchema.parse(again.body)
    assert.equal(booted.id, reservedBody.id)
    assert.equal(booted.state, "booting")
    if (booted.state !== "booting") return
    const server = await ownedServer(fleet, player.token, booted.server_id)
    assert.equal(server.phase, "joinable")
    if (server.phase !== "joinable") return
    assert.match(server.join_address, /^127\.0\.0\.1:300\d{2}$/)
    assert.equal(server.players_max, 4)
    assert.equal(memory.worlds.some((world) => world.server_id === server.id && world.players === 4), true)
    assert.equal(JSON.stringify(memory.worlds).includes(server.password), false)

    const hidden = await call(fleet.url, `/v1/servers/${server.id}`, { headers: { authorization: `Bearer ${stranger.token}` } })
    assert.equal(hidden.status, 404)
    const wrongRelease = await post(fleet.url, `/v1/allocations/${booted.id}/release`, stranger.token, {})
    assert.equal(wrongRelease.status, 404)

    const conflict = await post(fleet.url, "/v1/allocations", player.token, { ...retryBody, players: 3 }, "retry-boot")
    assert.equal(conflict.status, 409)

    const studioBoot = await post(fleet.url, "/v1/allocations", studio.token, bootBody("A", 2), "stage-boot")
    const studioAllocation = allocationSchema.parse(studioBoot.body)
    assert.equal(studioAllocation.state, "booting")
    if (studioAllocation.state !== "booting") return
    const stage = await ownedServer(fleet, studio.token, studioAllocation.server_id)
    assert.equal(stage.phase, "joinable")
    if (stage.phase !== "joinable") return
    const stagePort = Number(stage.join_address.split(":")[1])
    assert.equal(stagePort >= 30100 && stagePort <= 30131, true)

    const log = JSON.stringify(eventsOf(fleet.dataDir))
    assert.equal(log.includes(server.password), false)
    assert.equal(log.includes(stage.password), false)
    assert.equal(log.includes("allocation.reserved"), true)
    assert.equal(log.includes("server.joinable"), true)

    const stopped = await post(fleet.url, `/v1/servers/${server.id}/stop`, player.token, {})
    const stoppedServer = serverSchema.parse(stopped.body)
    assert.equal(stoppedServer.phase, "stopped")
    if (stoppedServer.phase === "stopped") {
      assert.equal(stoppedServer.password, null)
      assert.equal(stoppedServer.join_address, server.join_address)
    }
    const stillBooting = allocationsOnDisk(fleet.dataDir).find((item) => item.id === booted.id)
    assert.equal(stillBooting?.state, "booting")
    const refused = await post(fleet.url, "/v1/allocations", player.token, retryBody, "after-stop")
    assert.equal(refused.status, 409)

    const released = allocationSchema.parse((await post(fleet.url, `/v1/allocations/${booted.id}/release`, player.token, {})).body)
    const repeated = allocationSchema.parse((await post(fleet.url, `/v1/allocations/${booted.id}/release`, player.token, {})).body)
    assert.equal(released.state, "released")
    assert.deepEqual(repeated, released)
    const releaseEvents = eventsOf(fleet.dataDir).filter((event) => isRecord(event) && event.type === "allocation.released")
    assert.equal(releaseEvents.length, 1)
  })
})

function defer(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function waitForStateWrite(dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const watcher = watch(dir, { persistent: false }, (_event, filename) => {
      const name = typeof filename === "string" ? filename : ""
      if (name !== "state.json") return
      clearTimeout(timer)
      watcher.close()
      resolve()
    })
    const timer = setTimeout(() => {
      watcher.close()
      reject(new Error("the retry did not reach the fleet"))
    }, 2000)
  })
}

test("a pending boot retry does not start a second process", async () => {
  const player = identity("player")
  const entered = defer()
  const release = defer()
  let pulls = 0
  const memory = memoryHost({
    pull: () => {
      pulls += 1
      if (pulls > 1) return Promise.resolve()
      entered.resolve()
      return release.promise
    },
  })
  await withFleet(memory.host, [player], async (fleet) => {
    const holdId = mintHoldId()
    const body = bootBody("A", 4, holdId)
    const reserved = await post(fleet.url, "/v1/allocations", player.token, {
      intent: "reserve",
      hold_id: holdId,
      catalog_entry_id: stubCatalogId(),
      pool: "A",
    })
    const reservedBody = allocationSchema.parse(reserved.body)
    assert.equal(reservedBody.state, "reserved")

    const first = post(fleet.url, "/v1/allocations", player.token, body, "trial-boot")
    await entered.promise
    const serverId = serverIdOnDisk(fleet.dataDir)
    if (!serverId) throw new Error("boot did not record a server")
    const hidden = await ownedServer(fleet, player.token, serverId)
    assert.equal(hidden.phase, "booting")
    if (hidden.phase !== "booting") return
    assert.equal(hidden.join_address, null)
    assert.equal(hidden.password, null)
    assert.equal(hidden.invite_path, null)
    assert.equal(hidden.hold_id, holdId)
    assert.equal(hidden.payment_id, body.payment_id)
    assert.equal(hidden.tenant_id, player.tenantId)
    const listed = await call(fleet.url, "/v1/servers", { headers: { authorization: `Bearer ${player.token}` } })
    assert.equal(listed.status, 200)
    if (!isRecord(listed.body) || !Array.isArray(listed.body.servers)) throw new Error("server list is missing")
    const visible = listed.body.servers.map((item) => serverSchema.parse(item))
    assert.equal(visible.length, 1)
    assert.equal(visible[0]?.phase, "booting")
    assert.equal(memory.allocations, 1)
    assert.equal(memory.starts, 0)

    const written = waitForStateWrite(fleet.dataDir)
    const second = post(fleet.url, "/v1/allocations", player.token, body, "trial-boot")
    await written
    assert.equal(pulls, 1)
    assert.equal(memory.allocations, 1)
    assert.equal(memory.starts, 0)
    const rows = allocationsOnDisk(fleet.dataDir).filter((item) => item.hold_id === holdId)
    assert.equal(rows.length, 1)
    assert.equal(rows[0]?.id, reservedBody.id)

    release.resolve()
    const finished = allocationSchema.parse((await first).body)
    const retried = allocationSchema.parse((await second).body)
    assert.equal(finished.state, "booting")
    assert.equal(retried.state, "booting")
    if (finished.state !== "booting" || retried.state !== "booting") return
    assert.equal(finished.id, reservedBody.id)
    assert.equal(retried.id, reservedBody.id)
    assert.equal(finished.server_id, serverId)
    assert.equal(retried.server_id, serverId)
    assert.equal(pulls, 1)
    assert.equal(memory.allocations, 1)
    assert.equal(memory.starts, 1)

    const ready = await ownedServer(fleet, player.token, serverId)
    assert.equal(ready.phase, "joinable")
    if (ready.phase !== "joinable") return
    assert.equal(ready.hold_id, holdId)
    assert.equal(ready.payment_id, body.payment_id)
    assert.equal(ready.tenant_id, player.tenantId)
    assert.match(ready.join_address, /^127\.0\.0\.1:\d+$/)
    assert.match(ready.invite_path, /^\/j\/[A-Za-z0-9]{4,16}$/)
    assert.equal(ready.password.length > 0, true)
    assert.equal(JSON.stringify(eventsOf(fleet.dataDir)).includes(ready.password), false)
    assert.equal(JSON.stringify(memory.worlds).includes(ready.password), false)
  })
})

test("stop while a server is booting is rejected", async () => {
  const player = identity("player")
  const memory = memoryHost({
    pull: () => new Promise((resolve) => setTimeout(resolve, 300)),
  })
  await withFleet(memory.host, [player], async (fleet) => {
    const pending = post(fleet.url, "/v1/allocations", player.token, bootBody("A"), "slow-boot")
    let serverId: string | null = null
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const id = serverIdOnDisk(fleet.dataDir)
      if (id) {
        const response = await call(fleet.url, `/v1/servers/${id}`, { headers: { authorization: `Bearer ${player.token}` } })
        if (response.status === 200 && serverSchema.parse(response.body).phase === "booting") {
          serverId = id
          break
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    if (!serverId) throw new Error("boot did not start")
    const early = await post(fleet.url, `/v1/servers/${serverId}/stop`, player.token, {})
    assert.equal(early.status, 409)
    const finished = allocationSchema.parse((await pending).body)
    assert.equal(finished.state, "booting")
    const server = await ownedServer(fleet, player.token, serverId)
    assert.equal(server.phase, "joinable")
  })
})

test("a paused stub is not sold", async () => {
  const platformDir = mkdtempSync(join(tmpdir(), "slipworks-platform-"))
  const dataDir = mkdtempSync(join(tmpdir(), "slipworks-fleet-"))
  writeFileSync(
    join(platformDir, "state.json"),
    `${JSON.stringify({
      catalog: {
        entries: [
          {
            status: "paused",
            id: stubCatalogId(),
            berth: "01",
            slug: "stub",
            players_max: 8,
            image_ref: "stub:1.4",
          },
        ],
      },
      tenants: [],
      tokens: [],
    })}\n`,
  )
  const player = identity("player")
  const memory = memoryHost()
  const fleet = await startFleet({
    dataDir,
    port: 0,
    host: memory.host,
    sessions: [player],
    platformDataDir: platformDir,
  })
  try {
    const response = await post(fleet.url, "/v1/allocations", player.token, bootBody("A"))
    assert.equal(response.status, 409)
    assert.equal(errorSchema.parse(response.body).error.code, "catalog_not_sellable")
    assert.equal(memory.allocations, 0)
  } finally {
    await fleet.close()
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(platformDir, { recursive: true, force: true })
  }
})

test("a real container reaches joinable, reports the join address, and releases", { timeout: 180_000 }, async (t) => {
  try {
    await docker(["version"])
  } catch {
    t.skip("docker is not installed")
    return
  }
  await removeSlipworksContainers()
  const player = identity("player")
  const studio = identity("studio")
  const stranger = identity("player")
  await withFleet(undefined, [player, studio, stranger], async (fleet) => {
    const yardBody = bootBody("A", 4)
    const [first, second] = await Promise.all([
      post(fleet.url, "/v1/allocations", player.token, yardBody, "yard-once"),
      post(fleet.url, "/v1/allocations", player.token, yardBody, "yard-once"),
    ])
    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    const yardAllocation = allocationSchema.parse(first.body)
    assert.equal(allocationSchema.parse(second.body).id, yardAllocation.id)
    assert.equal(yardAllocation.state, "booting")
    if (yardAllocation.state !== "booting") return
    const yard = await ownedServer(fleet, player.token, yardAllocation.server_id)
    assert.equal(yard.phase, "joinable", yard.phase === "failed" ? yard.failure.message : yard.phase)
    if (yard.phase !== "joinable") return

    const stageAllocation = allocationSchema.parse((await post(fleet.url, "/v1/allocations", studio.token, bootBody("A", 4), "stage-once")).body)
    assert.equal(stageAllocation.state, "booting")
    if (stageAllocation.state !== "booting") return
    const stage = await ownedServer(fleet, studio.token, stageAllocation.server_id)
    assert.equal(stage.phase, "joinable", stage.phase === "failed" ? stage.failure.message : stage.phase)
    if (stage.phase !== "joinable") return

    const yardPort = Number(yard.join_address.split(":")[1])
    const stagePort = Number(stage.join_address.split(":")[1])
    assert.equal(yardPort >= 30000 && yardPort <= 30031, true)
    assert.equal(stagePort >= 30100 && stagePort <= 30131, true)
    assert.equal(JSON.stringify(yardAllocation).includes(yard.password), false)

    const names = (await docker(["ps", "--format", "{{.Names}}", "--filter", "name=slipworks-"])).split("\n").filter((line) => line.length > 0)
    assert.deepEqual(names.sort(), [`slipworks-stage-a-${stagePort}`, `slipworks-yard-a-${yardPort}`].sort())
    await docker(["network", "inspect", "slipworks-yard"])
    await docker(["network", "inspect", "slipworks-stage"])

    for (const server of [yard, stage]) {
      if (server.phase !== "joinable") continue
      const health = await fetch(`http://${server.join_address}/health`)
      assert.equal((await health.text()).trim(), "ok")
      const worldResponse = await fetch(`http://${server.join_address}/world.json`)
      const worldText = await worldResponse.text()
      assert.equal(worldText.includes(server.password), false)
      const world = parseJson(worldText)
      assert.equal(isRecord(world) && world.server_id, server.id)
    }

    const hidden = await call(fleet.url, `/v1/servers/${yard.id}`, { headers: { authorization: `Bearer ${stranger.token}` } })
    assert.equal(hidden.status, 404)
    const log = JSON.stringify(eventsOf(fleet.dataDir))
    assert.equal(log.includes(yard.password), false)
    assert.equal(log.includes(stage.password), false)
    assert.equal(eventsOf(fleet.dataDir).some((event) => isRecord(event) && event.type === "server.joinable"), true)

    const released = allocationSchema.parse((await post(fleet.url, `/v1/allocations/${yardAllocation.id}/release`, player.token, {})).body)
    const repeated = allocationSchema.parse((await post(fleet.url, `/v1/allocations/${yardAllocation.id}/release`, player.token, {})).body)
    assert.equal(released.state, "released")
    assert.deepEqual(repeated, released)
    await post(fleet.url, `/v1/allocations/${stageAllocation.id}/release`, studio.token, {})
    const left = await docker(["ps", "-aq", "--filter", "name=slipworks-"])
    assert.equal(left.trim(), "")
    const releaseCount = eventsOf(fleet.dataDir).filter((event) => isRecord(event) && event.type === "allocation.released").length
    assert.equal(releaseCount, 2)
    const health = await call(fleet.url, "/health")
    assert.deepEqual(healthSchema.parse(health.body), { ok: true })
  })
})
