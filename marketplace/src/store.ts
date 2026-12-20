import { createHash } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import {
  askSchema,
  auditIdSchema,
  eventSchema,
  instantSchema,
  memberIdSchema,
  requestIdSchema,
  sha256Schema,
  tenantIdSchema,
  type SlipEvent,
} from "@slipworks/contracts"
import { orderSchema, type Order } from "./order.ts"

const actorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("member"), id: memberIdSchema }).strict(),
  z.object({ kind: z.literal("system"), id: z.literal("marketplace") }).strict(),
])

export const marketAuditSchema = z
  .object({
    id: auditIdSchema,
    at: instantSchema,
    tenant_id: tenantIdSchema.nullable(),
    actor: actorSchema,
    action: z.enum([
      "ask.create",
      "quote.create",
      "hold.place",
      "hold.release",
      "hold.expire",
      "payment.authorize",
      "payment.decline",
      "payment.capture",
      "payment.release",
      "trial.start",
      "webhook.apply",
      "webhook.ignore",
    ]),
    subject: z
      .object({
        type: z.enum(["ask", "booking", "hold", "payment"]),
        id: z.string().min(1).max(80),
      })
      .strict(),
    request_id: requestIdSchema,
    summary: z.string().min(1).max(240),
  })
  .strict()

export type MarketAudit = z.infer<typeof marketAuditSchema>

const replaySchema = z
  .object({
    key: z.string().min(1).max(200),
    request_hash: sha256Schema,
    status: z.number().int().min(200).max(499),
    body: z.unknown(),
  })
  .strict()

const stateSchema = z
  .object({
    asks: z.array(askSchema),
    orders: z.array(orderSchema),
    replays: z.array(replaySchema),
    webhook_ids: z.array(z.string().min(1).max(120)),
  })
  .strict()

export type MarketState = z.infer<typeof stateSchema>
export type Replay = z.infer<typeof replaySchema>

export function emptyState(): MarketState {
  return { asks: [], orders: [], replays: [], webhook_ids: [] }
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

export class FileStore {
  #dir: string

  constructor(dir: string) {
    this.#dir = dir
  }

  load(): MarketState {
    const path = join(this.#dir, "state.json")
    if (!existsSync(path)) return emptyState()
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
    return stateSchema.parse(parsed)
  }

  save(state: MarketState): void {
    const checked = stateSchema.parse(state)
    mkdirSync(this.#dir, { recursive: true })
    const path = join(this.#dir, "state.json")
    const tmp = join(this.#dir, `state.json.${process.pid}.tmp`)
    writeFileSync(tmp, `${JSON.stringify(checked)}\n`)
    renameSync(tmp, path)
  }

  appendAudit(record: MarketAudit): void {
    const checked = marketAuditSchema.parse(record)
    mkdirSync(this.#dir, { recursive: true })
    appendFileSync(join(this.#dir, "audit.jsonl"), `${JSON.stringify(checked)}\n`)
  }

  appendEvent(event: SlipEvent): void {
    const checked = eventSchema.parse(event)
    mkdirSync(this.#dir, { recursive: true })
    appendFileSync(join(this.#dir, "events.jsonl"), `${JSON.stringify(checked)}\n`)
  }
}

export function remember(state: MarketState, record: Replay): void {
  state.replays.push(record)
  if (state.replays.length > 200) state.replays.splice(0, state.replays.length - 200)
}

export function findReplay(state: MarketState, key: string, requestHash: string): Replay | "conflict" | null {
  const found = state.replays.find((item) => item.key === key)
  if (!found) return null
  if (found.request_hash !== requestHash) return "conflict"
  return found
}

export function putOrder(state: MarketState, order: Order): void {
  const index = state.orders.findIndex((item) => item.id === order.id)
  if (index < 0) state.orders.push(order)
  else state.orders[index] = order
}

export function rememberWebhook(state: MarketState, id: string): void {
  state.webhook_ids.push(id)
  if (state.webhook_ids.length > 2_000) state.webhook_ids.splice(0, state.webhook_ids.length - 2_000)
}
