import type { AllocationId, CatalogEntry, CatalogId, HoldId, MemberId, PaymentId, ServerId, TenantId } from "@slipworks/contracts"
import type { ServerSpec } from "./order.ts"

export type Session = {
  tenantId: TenantId
  memberId: MemberId
}

export type SessionPort = {
  authenticate(token: string): Promise<Session | null>
}

export type SellableStub = Extract<CatalogEntry, { status: "sellable" }>

export type CatalogPort = {
  sellableStub(): Promise<SellableStub | null>
}

export class NexusError extends Error {
  constructor() {
    super("Fireworks Nexus is unavailable.")
    this.name = "NexusError"
  }
}

export class SpecError extends Error {
  constructor() {
    super("the ask did not yield a server spec")
    this.name = "SpecError"
  }
}

export type NexusPort = {
  readSpec(askText: string): Promise<ServerSpec>
}

export type BootResult = { outcome: "joinable"; serverId: ServerId } | { outcome: "failed" }

export type FleetPort = {
  reserve(input: {
    token: string
    holdId: HoldId
    catalogEntryId: CatalogId
    idempotencyKey: string
  }): Promise<{ allocationId: AllocationId; holdId: HoldId }>
  boot(input: {
    token: string
    holdId: HoldId
    catalogEntryId: CatalogId
    idempotencyKey: string
    paymentId: PaymentId
    players: number
    endsAt: string
  }): Promise<BootResult>
  release(input: { token: string; allocationId: AllocationId; idempotencyKey: string }): Promise<void>
}

export type StripePort = {
  authorize(input: {
    amountCents: number
    idempotencyKey: string
    paymentMethod: string
    bookingId: string
    holdId: string
    tenantId: string
  }): Promise<{ ok: true; id: string } | { ok: false }>
  capture(input: { id: string; idempotencyKey: string }): Promise<void>
  release(input: { id: string; idempotencyKey: string }): Promise<"canceled" | "refunded">
}

export type WebhookNotice = {
  id: string
  livemode: boolean
  kind: "succeeded" | "canceled" | "failed" | "other"
  paymentIntentId: string | null
  amount: number | null
  bookingId: string | null
  tenantId: string | null
}

export class PortError extends Error {
  readonly port: "catalog" | "session" | "fleet" | "stripe"

  constructor(port: PortError["port"]) {
    super(port)
    this.name = "PortError"
    this.port = port
  }
}
