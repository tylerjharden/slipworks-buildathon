import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import {
  auditRecordSchema,
  catalogSnapshotSchema,
  memberSchema,
  sha256Schema,
  tenantSchema,
  type AuditRecord,
  type Member,
  type Tenant,
} from "@slipworks/contracts"

const tokenRecordSchema = z
  .object({
    hash: sha256Schema,
    tenant_id: tenantSchema.shape.id,
    member_id: memberSchema.shape.id,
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
    tenants: z.array(tenantSchema),
    members: z.array(memberSchema),
    tokens: z.array(tokenRecordSchema),
    catalog: catalogSnapshotSchema.nullable(),
    idempotency: z.array(idempotencyRecordSchema),
  })
  .strict()

export type State = z.infer<typeof stateSchema>
export type IdempotencyRecord = z.infer<typeof idempotencyRecordSchema>

export function emptyState(): State {
  return {
    tenants: [],
    members: [],
    tokens: [],
    catalog: null,
    idempotency: [],
  }
}

export class FileStore {
  #dir: string

  constructor(dir: string) {
    this.#dir = dir
  }

  load(): State {
    const path = join(this.#dir, "state.json")
    if (!existsSync(path)) return emptyState()
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
    return stateSchema.parse(parsed)
  }

  save(state: State): void {
    const checked = stateSchema.parse(state)
    mkdirSync(this.#dir, { recursive: true })
    const path = join(this.#dir, "state.json")
    const tmp = join(this.#dir, `state.json.${process.pid}.tmp`)
    writeFileSync(tmp, `${JSON.stringify(checked)}\n`)
    renameSync(tmp, path)
  }

  appendAudit(record: AuditRecord): void {
    const checked = auditRecordSchema.parse(record)
    mkdirSync(this.#dir, { recursive: true })
    appendFileSync(join(this.#dir, "audit.jsonl"), `${JSON.stringify(checked)}\n`)
  }

  readAudit(): AuditRecord[] {
    const path = join(this.#dir, "audit.jsonl")
    if (!existsSync(path)) return []
    const records: AuditRecord[] = []
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (line.length === 0) continue
      const parsed: unknown = JSON.parse(line)
      const record = auditRecordSchema.safeParse(parsed)
      if (record.success) records.push(record.data)
    }
    return records
  }
}

export function remember(state: State, record: IdempotencyRecord): void {
  state.idempotency.push(record)
  if (state.idempotency.length > 200) {
    state.idempotency.splice(0, state.idempotency.length - 200)
  }
}

export function findReplay(state: State, key: string, requestHash: string): IdempotencyRecord | "conflict" | null {
  const found = state.idempotency.find((item) => item.key === key)
  if (!found) return null
  if (found.request_hash !== requestHash) return "conflict"
  return found
}

export function findSession(state: State, tokenHash: string): { tenant: Tenant; member: Member } | null {
  const token = state.tokens.find((item) => item.hash === tokenHash)
  if (!token) return null
  const tenant = state.tenants.find((item) => item.id === token.tenant_id)
  const member = state.members.find((item) => item.id === token.member_id && item.tenant_id === token.tenant_id)
  if (!tenant || !member) return null
  return { tenant, member }
}

