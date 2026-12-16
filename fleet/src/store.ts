import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, appendFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import {
  allocationSchema,
  eventSchema,
  memberIdSchema,
  serverSchema,
  sha256Schema,
  tenantIdSchema,
  tenantKindSchema,
  type Allocation,
  type Server,
  type SlipEvent,
} from "@slipworks/contracts"
import { platformSessionSchema } from "./catalog.ts"
import { hostSlotSchema, type HostSlot } from "./host.ts"

const sessionSchema = z
  .object({
    hash: sha256Schema,
    tenant_id: tenantIdSchema,
    member_id: memberIdSchema,
    kind: tenantKindSchema,
  })
  .strict()

const idempotencyRecordSchema = z
  .object({
    key: z.string().min(1).max(200),
    request_hash: sha256Schema,
    status: z.number().int().min(200).max(299),
    body: z.unknown(),
  })
  .strict()

const stateSchema = z
  .object({
    allocations: z.array(allocationSchema),
    servers: z.array(serverSchema),
    slots: z.array(hostSlotSchema),
    sessions: z.array(sessionSchema),
    idempotency: z.array(idempotencyRecordSchema),
  })
  .strict()

export type FleetState = z.infer<typeof stateSchema>
export type SessionRecord = z.infer<typeof sessionSchema>
export type IdempotencyRecord = z.infer<typeof idempotencyRecordSchema>

export function adoptSession(input: { tokenHash: string; tenantId: string; memberId: string; kind: SessionRecord["kind"] }): SessionRecord {
  return sessionSchema.parse({
    hash: input.tokenHash,
    tenant_id: input.tenantId,
    member_id: input.memberId,
    kind: input.kind,
  })
}

export function emptyState(): FleetState {
  return { allocations: [], servers: [], slots: [], sessions: [], idempotency: [] }
}

export class FileStore {
  #dir: string

  constructor(dir: string) {
    this.#dir = dir
  }

  get dir(): string {
    return this.#dir
  }

  load(): FleetState {
    const path = join(this.#dir, "state.json")
    if (!existsSync(path)) return emptyState()
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
    return stateSchema.parse(parsed)
  }

  save(state: FleetState): void {
    const checked = stateSchema.parse(state)
    mkdirSync(this.#dir, { recursive: true })
    const path = join(this.#dir, "state.json")
    const tmp = join(this.#dir, `state.json.${process.pid}.tmp`)
    writeFileSync(tmp, `${JSON.stringify(checked)}\n`)
    renameSync(tmp, path)
  }

  appendEvent(event: SlipEvent): void {
    const checked = eventSchema.parse(event)
    mkdirSync(this.#dir, { recursive: true })
    appendFileSync(join(this.#dir, "events.jsonl"), `${JSON.stringify(checked)}\n`)
  }
}

export function remember(state: FleetState, record: IdempotencyRecord): void {
  state.idempotency.push(record)
  if (state.idempotency.length > 200) state.idempotency.splice(0, state.idempotency.length - 200)
}

export function findReplay(
  state: FleetState,
  key: string,
  requestHash: string,
): IdempotencyRecord | "conflict" | null {
  const found = state.idempotency.find((item) => item.key === key)
  if (!found) return null
  if (found.request_hash !== requestHash) return "conflict"
  return found
}

export function readPlatformSessions(platformDataDir: string | undefined): SessionRecord[] {
  if (!platformDataDir) return []
  const path = join(platformDataDir, "state.json")
  if (!existsSync(path)) return []
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
  const result = platformSessionSchema.safeParse(parsed)
  if (!result.success) return []
  const kinds = new Map(result.data.tenants.map((tenant) => [tenant.id, tenant.kind]))
  const sessions: SessionRecord[] = []
  for (const token of result.data.tokens) {
    const kind = kinds.get(token.tenant_id)
    const record = sessionSchema.safeParse({
      hash: token.hash,
      tenant_id: token.tenant_id,
      member_id: token.member_id,
      kind,
    })
    if (record.success) sessions.push(record.data)
  }
  return sessions
}

export function putAllocation(state: FleetState, allocation: Allocation): void {
  const index = state.allocations.findIndex((item) => item.id === allocation.id)
  if (index < 0) state.allocations.push(allocation)
  else state.allocations[index] = allocation
}

export function putServer(state: FleetState, server: Server): void {
  const index = state.servers.findIndex((item) => item.id === server.id)
  if (index < 0) state.servers.push(server)
  else state.servers[index] = server
}

export function dropSlot(state: FleetState, serverId: HostSlot["server_id"]): HostSlot | undefined {
  const index = state.slots.findIndex((item) => item.server_id === serverId)
  if (index < 0) return undefined
  const slot = state.slots[index]
  if (!slot) return undefined
  state.slots.splice(index, 1)
  return slot
}
