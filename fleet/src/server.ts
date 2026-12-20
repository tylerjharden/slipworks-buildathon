import { createHash, randomBytes } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  allocationSchema,
  createAllocationRequestSchema,
  errorSchema,
  eventSchema,
  faceFor,
  healthSchema,
  idempotencyKeySchema,
  invitePathSchema,
  mintAllocationId,
  mintEventId,
  mintRequestId,
  mintServerId,
  passwordSchema,
  serverSchema,
  tokenSchema,
  type Allocation,
  type BootStepName,
  type BootSteps,
  type CreateAllocationRequest,
  type ErrorCode,
  type HoldId,
  type RequestId,
  type Server,
  type ServerId,
  type SlipEvent,
  type TenantId,
} from "@slipworks/contracts"
import { readSoldStub, type SoldStub } from "./catalog.ts"
import { createDockerHost } from "./docker-host.ts"
import type { GameHost, HostSlot } from "./host.ts"
import { activeStep, completeActive, failActive, initialSteps, stepsDone } from "./steps.ts"
import {
  adoptSession,
  dropSlot,
  FileStore,
  findReplay,
  putAllocation,
  putServer,
  readPlatformSessions,
  remember,
  type FleetState,
  type SessionRecord,
} from "./store.ts"

const BODY_LIMIT = 1_000_000
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
const ALLOCATION_ID = /^al_[0-9a-f]{32}$/
const SERVER_ID = /^sv_[0-9a-f]{32}$/

type Result = { status: number; body: unknown }
type Mutation<T> = { value: T; events: SlipEvent[] }
type BootRequest = Extract<CreateAllocationRequest, { intent: "boot" }>

type BootJob = {
  session: SessionRecord
  request: BootRequest
  key: string | null
  requestHash: string
  allocation: Allocation
  server: Server
  leftover?: HostSlot
}

type Gate =
  | { kind: "done"; result: Result }
  | { kind: "wait"; result: Promise<Result> }
  | { kind: "start"; job: BootJob; flightKey: string; promise: Promise<Result>; resolve: (value: Result) => void; reject: (error: unknown) => void }

class HttpError extends Error {
  readonly status: number
  readonly code: ErrorCode

  constructor(status: number, code: ErrorCode, message: string) {
    super(message)
    this.name = "HttpError"
    this.status = status
    this.code = code
  }
}

type FleetContext = {
  store: FileStore
  host: GameHost
  sold: SoldStub | null
  platformDataDir?: string
  tail: Promise<void>
  locks: Map<string, Promise<unknown>>
  inflight: Map<string, Promise<Result>>
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

function now(): string {
  return new Date().toISOString()
}

function mintPassword(): string {
  const bytes = randomBytes(16)
  let out = ""
  for (const byte of bytes) out += ALPHABET.charAt(byte % ALPHABET.length)
  return passwordSchema.parse(out)
}

function inviteFor(serverId: string): string {
  return invitePathSchema.parse(`/j/${serverId.slice(3, 11)}`)
}

function failureText(error: unknown): string {
  const raw = error instanceof Error ? error.message : "boot failed"
  const cleaned = raw.replace(/\s+/g, " ").trim().slice(0, 240)
  return cleaned.length > 0 ? cleaned : "boot failed"
}

function fleetEvent(input: {
  type: SlipEvent["type"]
  tenantId: TenantId
  correlationId: TenantId | ServerId
  data: unknown
}): SlipEvent {
  return eventSchema.parse({
    id: mintEventId(),
    type: input.type,
    occurred_at: now(),
    tenant_id: input.tenantId,
    correlation_id: input.correlationId,
    producer: "fleet",
    data: input.data,
  })
}

function defer<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function sendJson(res: ServerResponse, status: number, body: unknown, requestId: RequestId): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "x-request-id": requestId,
  })
  res.end(payload)
}

function errorBody(code: ErrorCode, message: string, requestId: RequestId): unknown {
  return errorSchema.parse({ error: { code, message, request_id: requestId } })
}

async function readRaw(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > BODY_LIMIT) throw new HttpError(400, "invalid", "body is too large")
    chunks.push(buf)
  }
  if (size === 0) throw new HttpError(400, "invalid", "body is required")
  return Buffer.concat(chunks).toString("utf8")
}

function readJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    throw new HttpError(400, "invalid", "body is not JSON")
  }
}

function idempotencyKey(req: IncomingMessage): string | null {
  const value = req.headers["idempotency-key"]
  if (value === undefined) return null
  if (Array.isArray(value) || !idempotencyKeySchema.safeParse(value).success) {
    throw new HttpError(400, "invalid", "idempotency key is invalid")
  }
  return value
}

function exclusive<T>(ctx: FleetContext, fn: () => Promise<T>): Promise<T> {
  const run = ctx.tail.then(fn, fn)
  ctx.tail = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

function withState<T>(ctx: FleetContext, fn: (state: FleetState) => Mutation<T> | Promise<Mutation<T>>): Promise<T> {
  return exclusive(ctx, async () => {
    const state = ctx.store.load()
    const mutation = await fn(state)
    ctx.store.save(state)
    for (const event of mutation.events) ctx.store.appendEvent(event)
    return mutation.value
  })
}

function lockServer<T>(ctx: FleetContext, id: string, fn: () => Promise<T>): Promise<T> {
  const prev = ctx.locks.get(id) ?? Promise.resolve()
  const run = prev.then(fn, fn)
  ctx.locks.set(
    id,
    run.then(
      () => undefined,
      () => undefined,
    ),
  )
  return run
}

function requireSession(ctx: FleetContext, state: FleetState, req: IncomingMessage): SessionRecord {
  const header = req.headers.authorization
  if (typeof header !== "string" || !header.startsWith("Bearer ")) {
    throw new HttpError(401, "unauthorized", "bearer token is required")
  }
  const token = header.slice("Bearer ".length)
  if (!tokenSchema.safeParse(token).success) throw new HttpError(401, "unauthorized", "bearer token is required")
  const hash = sha256(token)
  let session = state.sessions.find((item) => item.hash === hash)
  if (!session && ctx.platformDataDir) {
    try {
      session = readPlatformSessions(ctx.platformDataDir).find((item) => item.hash === hash)
    } catch {
      session = undefined
    }
    if (session) state.sessions.push(session)
  }
  if (!session) throw new HttpError(401, "unauthorized", "bearer token is required")
  return session
}

function replayKey(memberId: string, key: string): string {
  return `allocation ${memberId} ${key}`
}

function takeReplay(state: FleetState, key: string | null, memberId: string, requestHash: string): Result | null {
  if (key === null) return null
  const found = findReplay(state, replayKey(memberId, key), requestHash)
  if (found === "conflict") throw new HttpError(409, "conflict", "idempotency key was used with a different body")
  if (found === null) return null
  return { status: found.status, body: found.body }
}

function storeReplay(state: FleetState, key: string | null, memberId: string, requestHash: string, body: unknown): void {
  if (key === null) return
  remember(state, { key: replayKey(memberId, key), request_hash: requestHash, status: 200, body })
}

function findAllocation(state: FleetState, tenantId: TenantId, allocationId: string): Allocation | undefined {
  return state.allocations.find((item) => item.id === allocationId && item.tenant_id === tenantId)
}

function findHold(state: FleetState, tenantId: TenantId, holdId: HoldId): Allocation | undefined {
  return state.allocations.find((item) => item.tenant_id === tenantId && item.hold_id === holdId && item.state !== "released")
}

function findOwnedServer(state: FleetState, tenantId: TenantId, serverId: string): Server | undefined {
  return state.servers.find((item) => item.id === serverId && item.tenant_id === tenantId)
}

function assertStub(ctx: FleetContext, catalogId: string, players: number, endsAt: string): SoldStub {
  if (!ctx.sold || catalogId !== ctx.sold.id) throw new HttpError(409, "catalog_not_sellable", "only the stub is sold")
  if (players > ctx.sold.playersMax) throw new HttpError(400, "invalid", "players exceed the stub")
  if (Date.parse(endsAt) <= Date.now()) throw new HttpError(400, "invalid", "window has ended")
  return ctx.sold
}

function coreOf(server: Server) {
  return {
    id: server.id,
    tenant_id: server.tenant_id,
    hold_id: server.hold_id,
    payment_id: server.payment_id,
    catalog_entry_id: server.catalog_entry_id,
    pool: server.pool,
    berth: server.berth,
    players_online: 0,
    players_max: server.players_max,
    idle_stop_minutes: server.idle_stop_minutes,
    ends_at: server.ends_at,
  }
}

function bootingServer(input: {
  id: ServerId
  tenantId: TenantId
  holdId: HoldId
  paymentId: BootRequest["payment_id"]
  catalogId: BootRequest["catalog_entry_id"]
  pool: BootRequest["pool"]
  berth: string
  players: number
  idle: number
  endsAt: string
  steps: BootSteps
}): Server {
  return serverSchema.parse({
    phase: "booting",
    id: input.id,
    tenant_id: input.tenantId,
    hold_id: input.holdId,
    payment_id: input.paymentId,
    catalog_entry_id: input.catalogId,
    pool: input.pool,
    berth: input.berth,
    players_online: 0,
    players_max: input.players,
    idle_stop_minutes: input.idle,
    ends_at: input.endsAt,
    join_address: null,
    password: null,
    invite_path: null,
    failure: null,
    steps: input.steps,
  })
}

function asJoinable(server: Server, steps: BootSteps, address: string): Server {
  return serverSchema.parse({
    ...coreOf(server),
    phase: "joinable",
    join_address: address,
    password: mintPassword(),
    invite_path: inviteFor(server.id),
    failure: null,
    steps,
  })
}

function asFailed(server: Server, steps: BootSteps, message: string): Server {
  const failed = steps.find((step) => step.state === "failed")
  if (!failed) throw new Error("failed boot is missing a step")
  return serverSchema.parse({
    ...coreOf(server),
    phase: "failed",
    join_address: null,
    password: null,
    invite_path: null,
    failure: { step: failed.name, message },
    steps,
  })
}

function asStopped(server: Server): Server {
  return serverSchema.parse({
    ...coreOf(server),
    phase: "stopped",
    join_address: server.phase === "stopped" || server.phase === "joinable" ? server.join_address : null,
    password: null,
    invite_path: null,
    failure: null,
    steps: server.steps,
  })
}

function endServer(server: Server, message: string): { server: Server; events: SlipEvent[] } {
  switch (server.phase) {
    case "joinable":
      return {
        server: asStopped(server),
        events: [
          fleetEvent({
            type: "server.stopped",
            tenantId: server.tenant_id,
            correlationId: server.id,
            data: { server_id: server.id },
          }),
        ],
      }
    case "booting": {
      const name = activeStep(server.steps)
      if (!name) throw new Error("booting server has no active step")
      const failed = asFailed(server, failActive(server.steps, name), message)
      return {
        server: failed,
        events: [
          fleetEvent({
            type: "server.boot.failed",
            tenantId: server.tenant_id,
            correlationId: server.id,
            data: { server_id: server.id, name, message },
          }),
        ],
      }
    }
    case "failed":
    case "stopped":
      return { server, events: [] }
    default: {
      const unreachable: never = server
      return unreachable
    }
  }
}

function releasedAllocation(allocation: Allocation): Allocation {
  return allocationSchema.parse({
    id: allocation.id,
    tenant_id: allocation.tenant_id,
    catalog_entry_id: allocation.catalog_entry_id,
    hold_id: allocation.hold_id,
    pool: allocation.pool,
    intent: allocation.intent,
    state: "released",
    server_id: null,
  })
}

function reserve(ctx: FleetContext, state: FleetState, req: IncomingMessage, request: Extract<CreateAllocationRequest, { intent: "reserve" }>, key: string | null, requestHash: string): Mutation<Result> {
  const session = requireSession(ctx, state, req)
  const replay = takeReplay(state, key, session.member_id, requestHash)
  if (replay) return { value: replay, events: [] }
  if (!ctx.sold || request.catalog_entry_id !== ctx.sold.id) throw new HttpError(409, "catalog_not_sellable", "only the stub is sold")
  const existing = findHold(state, session.tenant_id, request.hold_id)
  if (existing) {
    if (existing.state === "reserved" && existing.pool === request.pool && existing.catalog_entry_id === request.catalog_entry_id) {
      return { value: { status: 200, body: existing }, events: [] }
    }
    throw new HttpError(409, "conflict", "hold already has an allocation")
  }
  const allocation = allocationSchema.parse({
    id: mintAllocationId(),
    tenant_id: session.tenant_id,
    catalog_entry_id: request.catalog_entry_id,
    hold_id: request.hold_id,
    pool: request.pool,
    intent: "reserve",
    state: "reserved",
    server_id: null,
  })
  putAllocation(state, allocation)
  storeReplay(state, key, session.member_id, requestHash, allocation)
  return {
    value: { status: 200, body: allocation },
    events: [
      fleetEvent({
        type: "allocation.reserved",
        tenantId: session.tenant_id,
        correlationId: session.tenant_id,
        data: { allocation_id: allocation.id, hold_id: allocation.hold_id },
      }),
    ],
  }
}

function prepareBoot(ctx: FleetContext, state: FleetState, req: IncomingMessage, request: BootRequest, key: string | null, requestHash: string): Mutation<Gate> {
  const session = requireSession(ctx, state, req)
  const replay = takeReplay(state, key, session.member_id, requestHash)
  if (replay) return { value: { kind: "done", result: replay }, events: [] }
  const sold = assertStub(ctx, request.catalog_entry_id, request.players, request.ends_at)
  const flightKey = `${session.tenant_id}:${request.hold_id}`
  const running = ctx.inflight.get(flightKey)
  if (running) return { value: { kind: "wait", result: running }, events: [] }

  const existing = findHold(state, session.tenant_id, request.hold_id)
  if (existing && (existing.pool !== request.pool || existing.catalog_entry_id !== request.catalog_entry_id)) {
    throw new HttpError(409, "conflict", "hold already has an allocation")
  }

  let leftover: HostSlot | undefined
  let serverId = mintServerId()
  let allocationId = existing?.id ?? mintAllocationId()
  if (existing?.state === "booting" && existing.server_id) {
    const current = findOwnedServer(state, session.tenant_id, existing.server_id)
    if (!current) throw new HttpError(409, "conflict", "allocation is missing its server")
    if (current.phase === "joinable") return { value: { kind: "done", result: { status: 200, body: existing } }, events: [] }
    if (current.phase === "stopped") throw new HttpError(409, "conflict", "server is stopped")
    serverId = current.id
    allocationId = existing.id
    if (current.phase === "failed") leftover = dropSlot(state, current.id)
  }

  const server = bootingServer({
    id: serverId,
    tenantId: session.tenant_id,
    holdId: request.hold_id,
    paymentId: request.payment_id,
    catalogId: request.catalog_entry_id,
    pool: request.pool,
    berth: sold.berth,
    players: request.players,
    idle: request.idle_stop_minutes ?? 30,
    endsAt: request.ends_at,
    steps: initialSteps(),
  })
  const allocation = allocationSchema.parse({
    id: allocationId,
    tenant_id: session.tenant_id,
    catalog_entry_id: request.catalog_entry_id,
    hold_id: request.hold_id,
    pool: request.pool,
    intent: "boot",
    state: "booting",
    server_id: serverId,
  })
  putServer(state, server)
  putAllocation(state, allocation)
  const pending = defer<Result>()
  const job: BootJob = { session, request, key, requestHash, allocation, server, leftover }
  return {
    value: { kind: "start", job, flightKey, promise: pending.promise, resolve: pending.resolve, reject: pending.reject },
    events: [
      fleetEvent({
        type: "server.boot.started",
        tenantId: session.tenant_id,
        correlationId: server.id,
        data: { server_id: server.id },
      }),
    ],
  }
}

async function performStep(ctx: FleetContext, job: BootJob, name: BootStepName, slot: HostSlot | undefined): Promise<{ halt: boolean; result?: Result; slot?: HostSlot }> {
  const phase = await withState(ctx, (state) => {
    const server = findOwnedServer(state, job.session.tenant_id, job.server.id)
    return { value: server?.phase ?? "stopped", events: [] }
  })
  if (phase === "joinable") {
    const allocation = await withState(ctx, (state) => ({ value: findHold(state, job.session.tenant_id, job.request.hold_id), events: [] }))
    return { halt: true, result: { status: 200, body: allocation }, slot }
  }
  if (phase !== "booting") {
    const allocation = await withState(ctx, (state) => ({ value: findHold(state, job.session.tenant_id, job.request.hold_id), events: [] }))
    return { halt: true, result: { status: 200, body: allocation }, slot }
  }

  const active = await withState(ctx, (state) => {
    const server = findOwnedServer(state, job.session.tenant_id, job.server.id)
    return { value: server && server.phase === "booting" ? activeStep(server.steps) : null, events: [] }
  })
  if (active !== name) return { halt: false, slot }

  const started = performance.now()
  try {
    let address: string | undefined
    let nextSlot = slot
    if (name === "reserve_berth") {
      nextSlot =
        slot ??
        (await ctx.host.allocate({
          server_id: job.server.id,
          fleet: faceFor(job.session.kind),
          pool: job.request.pool,
          world_dir: join(ctx.store.dir, "worlds", job.server.id),
        }))
    } else if (name === "pull_image") {
      await ctx.host.pullImage()
    } else if (name === "write_world") {
      if (!nextSlot) throw new Error("boot is missing a slot")
      await ctx.host.writeWorld(nextSlot, { server_id: job.server.id, players: job.request.players })
    } else if (name === "start_process") {
      if (!nextSlot) throw new Error("boot is missing a slot")
      await ctx.host.start(nextSlot)
    } else if (name === "health_check") {
      if (!nextSlot) throw new Error("boot is missing a slot")
      await ctx.host.health(nextSlot)
    } else if (name === "open_join") {
      if (!nextSlot) throw new Error("boot is missing a slot")
      address = await ctx.host.ingress(nextSlot)
    } else {
      const unreachable: never = name
      throw new Error(unreachable)
    }
    const duration = Math.max(0, Math.round(performance.now() - started))
    const result = await withState(ctx, (state) => finishStep(state, job, name, duration, nextSlot, address))
    return { halt: result.halt, result: result.result, slot: nextSlot }
  } catch (error) {
    const message = failureText(error)
    const failed = await withState(ctx, (state) => {
      const server = findOwnedServer(state, job.session.tenant_id, job.server.id)
      const allocation = findHold(state, job.session.tenant_id, job.request.hold_id)
      if (!server || server.phase !== "booting" || !allocation) {
        return { value: { allocation, slot: undefined as HostSlot | undefined }, events: [] }
      }
      const stepName = activeStep(server.steps) ?? name
      const next = asFailed(server, failActive(server.steps, stepName), message)
      putServer(state, next)
      const removed = dropSlot(state, server.id)
      return {
        value: { allocation, slot: removed ?? slot },
        events: [
          fleetEvent({
            type: "server.boot.failed",
            tenantId: job.session.tenant_id,
            correlationId: server.id,
            data: { server_id: server.id, name: stepName, message },
          }),
        ],
      }
    })
    if (failed.slot) await ctx.host.release(failed.slot).catch(() => undefined)
    return { halt: true, result: { status: 200, body: failed.allocation }, slot: undefined }
  }
}

function finishStep(
  state: FleetState,
  job: BootJob,
  name: BootStepName,
  duration: number,
  slot: HostSlot | undefined,
  address: string | undefined,
): Mutation<{ halt: boolean; result?: Result }> {
  const server = findOwnedServer(state, job.session.tenant_id, job.server.id)
  const allocation = findHold(state, job.session.tenant_id, job.request.hold_id)
  if (!server || server.phase !== "booting" || !allocation) return { value: { halt: true, result: { status: 200, body: allocation } }, events: [] }
  const steps = completeActive(server.steps, name, duration)
  const events: SlipEvent[] = [
    fleetEvent({
      type: "server.boot.step",
      tenantId: server.tenant_id,
      correlationId: server.id,
      data: { server_id: server.id, name, state: "done" },
    }),
  ]
  if (slot && name === "reserve_berth" && !state.slots.some((item) => item.server_id === server.id)) {
    state.slots.push(slot)
  }
  if (stepsDone(steps)) {
    if (!address) throw new Error("join address is missing")
    const joinable = asJoinable(server, steps, address)
    putServer(state, joinable)
    storeReplay(state, job.key, job.session.member_id, job.requestHash, allocation)
    events.push(
      fleetEvent({
        type: "server.joinable",
        tenantId: server.tenant_id,
        correlationId: server.id,
        data: { server_id: server.id, join_address: address },
      }),
    )
    return { value: { halt: true, result: { status: 200, body: allocation } }, events }
  }
  putServer(
    state,
    serverSchema.parse({
      ...coreOf(server),
      phase: "booting",
      join_address: null,
      password: null,
      invite_path: null,
      failure: null,
      steps,
    }),
  )
  return { value: { halt: false }, events }
}

async function runBoot(ctx: FleetContext, job: BootJob): Promise<Result> {
  if (job.leftover) await ctx.host.release(job.leftover).catch(() => undefined)
  let slot = await withState(ctx, (state) => ({
    value: state.slots.find((item) => item.server_id === job.server.id),
    events: [],
  }))
  const names: readonly BootStepName[] = ["reserve_berth", "pull_image", "write_world", "start_process", "health_check", "open_join"]
  for (const name of names) {
    const outcome = await lockServer(ctx, job.server.id, () => performStep(ctx, job, name, slot))
    if (outcome.slot) slot = outcome.slot
    if (outcome.halt) return outcome.result ?? { status: 200, body: job.allocation }
  }
  const allocation = await withState(ctx, (state) => ({
    value: findHold(state, job.session.tenant_id, job.request.hold_id) ?? job.allocation,
    events: [],
  }))
  return { status: 200, body: allocation }
}

async function boot(ctx: FleetContext, req: IncomingMessage, request: BootRequest, key: string | null, requestHash: string): Promise<Result> {
  const gate = await exclusive(ctx, async () => {
    const state = ctx.store.load()
    const mutation = prepareBoot(ctx, state, req, request, key, requestHash)
    ctx.store.save(state)
    for (const event of mutation.events) ctx.store.appendEvent(event)
    if (mutation.value.kind === "start") ctx.inflight.set(mutation.value.flightKey, mutation.value.promise)
    return mutation.value
  })
  if (gate.kind === "done") return gate.result
  if (gate.kind === "wait") return gate.result
  void runBoot(ctx, gate.job)
    .then(gate.resolve, gate.reject)
    .finally(() => {
      ctx.inflight.delete(gate.flightKey)
    })
  return gate.promise
}

async function releaseAllocation(ctx: FleetContext, req: IncomingMessage, allocationIdRaw: string): Promise<Result> {
  const parsed = ALLOCATION_ID.test(allocationIdRaw) ? allocationIdRaw : null
  if (parsed === null) throw new HttpError(404, "not_found", "allocation not found")
  const looked = await withState(ctx, (state) => {
    const session = requireSession(ctx, state, req)
    const allocation = findAllocation(state, session.tenant_id, parsed)
    if (!allocation) throw new HttpError(404, "not_found", "allocation not found")
    return { value: allocation, events: [] }
  })
  if (looked.state === "released") return { status: 200, body: looked }
  const lockId = looked.server_id ?? looked.id
  return lockServer(ctx, lockId, async () => {
    const changed = await withState(ctx, (state) => {
      const session = requireSession(ctx, state, req)
      const allocation = findAllocation(state, session.tenant_id, parsed)
      if (!allocation) throw new HttpError(404, "not_found", "allocation not found")
      if (allocation.state === "released") {
        const slot: HostSlot | undefined = undefined
        return { value: { allocation, slot }, events: [] }
      }
      const events: SlipEvent[] = []
      let slot: HostSlot | undefined
      if (allocation.server_id) {
        const server = findOwnedServer(state, session.tenant_id, allocation.server_id)
        if (server) {
          const ended = endServer(server, "released")
          putServer(state, ended.server)
          events.push(...ended.events)
          slot = dropSlot(state, allocation.server_id)
        }
      }
      const released = releasedAllocation(allocation)
      putAllocation(state, released)
      events.push(
        fleetEvent({
          type: "allocation.released",
          tenantId: session.tenant_id,
          correlationId: session.tenant_id,
          data: { allocation_id: released.id },
        }),
      )
      return { value: { allocation: released, slot }, events }
    })
    if (changed.slot) await ctx.host.release(changed.slot)
    return { status: 200, body: changed.allocation }
  })
}

async function stopServer(ctx: FleetContext, req: IncomingMessage, serverIdRaw: string): Promise<Result> {
  const parsed = SERVER_ID.test(serverIdRaw) ? serverIdRaw : null
  if (parsed === null) throw new HttpError(404, "not_found", "server not found")
  return lockServer(ctx, parsed, async () => {
    const changed = await withState(ctx, (state) => {
      const session = requireSession(ctx, state, req)
      const server = findOwnedServer(state, session.tenant_id, parsed)
      if (!server) throw new HttpError(404, "not_found", "server not found")
      if (server.phase === "booting") throw new HttpError(409, "conflict", "server is still booting")
      if (server.phase === "failed") throw new HttpError(409, "conflict", "server failed to boot")
      if (server.phase === "stopped") {
        const slot: HostSlot | undefined = undefined
        return { value: { server, slot }, events: [] }
      }
      const ended = endServer(server, "stopped")
      putServer(state, ended.server)
      const slot = dropSlot(state, server.id)
      return { value: { server: ended.server, slot }, events: ended.events }
    })
    if (changed.slot) await ctx.host.release(changed.slot)
    return { status: 200, body: changed.server }
  })
}

function readServer(ctx: FleetContext, state: FleetState, req: IncomingMessage, serverIdRaw: string): Result {
  const session = requireSession(ctx, state, req)
  const parsed = SERVER_ID.test(serverIdRaw) ? serverIdRaw : null
  if (parsed === null) throw new HttpError(404, "not_found", "server not found")
  const server = findOwnedServer(state, session.tenant_id, parsed)
  if (!server) throw new HttpError(404, "not_found", "server not found")
  return { status: 200, body: server }
}

function pathId(pathname: string, prefix: string, suffix = ""): string | null {
  if (!pathname.startsWith(prefix)) return null
  if (suffix.length > 0 && !pathname.endsWith(suffix)) return null
  const raw = pathname.slice(prefix.length, suffix.length > 0 ? -suffix.length : undefined)
  if (raw.length === 0 || raw.includes("/")) return null
  return decodeURIComponent(raw)
}

async function route(ctx: FleetContext, req: IncomingMessage): Promise<Result> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1")
  if (req.method === "GET" && url.pathname === "/health") return { status: 200, body: healthSchema.parse({ ok: true }) }

  if (req.method === "GET" && url.pathname === "/v1/servers") {
    return withState(ctx, (state) => {
      const session = requireSession(ctx, state, req)
      const servers = state.servers.filter((item) => item.tenant_id === session.tenant_id)
      return { value: { status: 200, body: { servers } }, events: [] }
    })
  }

  if (req.method === "POST" && url.pathname === "/v1/allocations") {
    const raw = await readRaw(req)
    const key = idempotencyKey(req)
    const requestHash = sha256(raw)
    const parsed = createAllocationRequestSchema.safeParse(readJson(raw))
    if (!parsed.success) throw new HttpError(400, "invalid", "allocation body is invalid")
    const body = parsed.data
    switch (body.intent) {
      case "reserve":
        return withState(ctx, (state) => reserve(ctx, state, req, body, key, requestHash))
      case "boot":
        return boot(ctx, req, body, key, requestHash)
      default: {
        const unreachable: never = body
        return unreachable
      }
    }
  }

  const releaseId = req.method === "POST" ? pathId(url.pathname, "/v1/allocations/", "/release") : null
  if (releaseId) return releaseAllocation(ctx, req, releaseId)

  const stopId = req.method === "POST" ? pathId(url.pathname, "/v1/servers/", "/stop") : null
  if (stopId) return stopServer(ctx, req, stopId)

  const serverId = req.method === "GET" ? pathId(url.pathname, "/v1/servers/") : null
  if (serverId) return withState(ctx, (state) => ({ value: readServer(ctx, state, req, serverId), events: [] }))

  throw new HttpError(404, "not_found", "route not found")
}

export async function startFleet(options: {
  dataDir: string
  port: number
  host?: GameHost
  imageDir?: string
  sessions?: { token: string; tenantId: string; memberId: string; kind: "player" | "studio" }[]
  platformDataDir?: string
  sold?: SoldStub
}): Promise<{ url: string; close(): Promise<void> }> {
  const store = new FileStore(options.dataDir)
  const state = store.load()
  for (const session of readPlatformSessions(options.platformDataDir)) {
    if (!state.sessions.some((item) => item.hash === session.hash)) state.sessions.push(session)
  }
  for (const session of options.sessions ?? []) {
    const hash = sha256(session.token)
    if (state.sessions.some((item) => item.hash === hash)) continue
    state.sessions.push(adoptSession({ tokenHash: hash, tenantId: session.tenantId, memberId: session.memberId, kind: session.kind }))
  }
  store.save(state)

  const imageDir = options.imageDir ?? fileURLToPath(new URL("../image/", import.meta.url))
  const host = options.host ?? createDockerHost(imageDir)
  host.restore(store.load().slots)
  const ctx: FleetContext = {
    store,
    host,
    sold: options.sold ?? readSoldStub(options.platformDataDir),
    platformDataDir: options.platformDataDir,
    tail: Promise.resolve(),
    locks: new Map(),
    inflight: new Map(),
  }

  const server = createServer((req, res) => {
    const requestId = mintRequestId()
    void route(ctx, req)
      .then((result) => {
        if (!res.headersSent) sendJson(res, result.status, result.body, requestId)
      })
      .catch((error: unknown) => {
        if (res.headersSent) return
        if (error instanceof HttpError) {
          sendJson(res, error.status, errorBody(error.code, error.message, requestId), requestId)
          return
        }
        const name = error instanceof Error ? error.name : "Error"
        process.stderr.write(`${JSON.stringify({ level: "error", request_id: requestId, name })}\n`)
        sendJson(res, 500, errorBody("invalid", "fleet failed", requestId), requestId)
      })
  })

  await new Promise<void>((resolve) => {
    server.listen(options.port, "127.0.0.1", () => resolve())
  })
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("fleet did not bind a port")

  return {
    url: `http://127.0.0.1:${address.port}`,
    close: async () => {
      await host.reap()
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    },
  }
}
