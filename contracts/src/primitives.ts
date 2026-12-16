import { randomUUID } from "node:crypto"
import { z } from "zod"

export const instantSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  .refine((value) => !Number.isNaN(Date.parse(value)))
export type Instant = z.infer<typeof instantSchema>

export const centsSchema = z.number().int().nonnegative().max(1_000_000).brand("Cents")
export type Cents = z.infer<typeof centsSchema>

export const positiveCentsSchema = z.number().int().min(1).max(1_000_000).brand("Cents")
export type PositiveCents = z.infer<typeof positiveCentsSchema>

export const usdSchema = z.literal("USD")

export const joinAddressSchema = z.string().regex(/^[a-z0-9.-]+:[0-9]{2,5}$/)
export const invitePathSchema = z.string().regex(/^\/j\/[A-Za-z0-9]{4,16}$/)
export const passwordSchema = z.string().regex(/^[A-Za-z0-9!@#%^*+=._-]{1,64}$/)
export const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)
export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/)
export const berthSchema = z.string().regex(/^\d{2}$/)
export const poolSchema = z.enum(["A", "B"])

function idSchema<const Prefix extends string>(prefix: Prefix) {
  return z
    .string()
    .regex(new RegExp(`^${prefix}_[0-9a-f]{32}$`))
    .brand(prefix)
}

function body(): string {
  return randomUUID().replaceAll("-", "")
}

export const askIdSchema = idSchema("ask")
export const quoteIdSchema = idSchema("qt")
export const holdIdSchema = idSchema("hd")
export const paymentIdSchema = idSchema("py")
export const bookingIdSchema = idSchema("bk")
export const serverIdSchema = idSchema("sv")
export const allocationIdSchema = idSchema("al")
export const tenantIdSchema = idSchema("tn")
export const memberIdSchema = idSchema("mb")
export const catalogIdSchema = idSchema("cat")
export const snapshotIdSchema = idSchema("snap")
export const auditIdSchema = idSchema("aud")
export const eventIdSchema = idSchema("ev")
export const requestIdSchema = idSchema("req")
export const runIdSchema = idSchema("run")
export const tokenSchema = idSchema("tok")

export type AskId = z.infer<typeof askIdSchema>
export type QuoteId = z.infer<typeof quoteIdSchema>
export type HoldId = z.infer<typeof holdIdSchema>
export type PaymentId = z.infer<typeof paymentIdSchema>
export type BookingId = z.infer<typeof bookingIdSchema>
export type ServerId = z.infer<typeof serverIdSchema>
export type AllocationId = z.infer<typeof allocationIdSchema>
export type TenantId = z.infer<typeof tenantIdSchema>
export type MemberId = z.infer<typeof memberIdSchema>
export type CatalogId = z.infer<typeof catalogIdSchema>
export type SnapshotId = z.infer<typeof snapshotIdSchema>
export type AuditId = z.infer<typeof auditIdSchema>
export type EventId = z.infer<typeof eventIdSchema>
export type RequestId = z.infer<typeof requestIdSchema>
export type RunId = z.infer<typeof runIdSchema>
export type Token = z.infer<typeof tokenSchema>

export const correlationIdSchema = z.union([
  askIdSchema,
  bookingIdSchema,
  serverIdSchema,
  snapshotIdSchema,
  tenantIdSchema,
])

export function millisBetween(start: Instant, end: Instant): number {
  return Date.parse(end) - Date.parse(start)
}

export function mintAskId(): AskId {
  return askIdSchema.parse(`ask_${body()}`)
}
export function mintQuoteId(): QuoteId {
  return quoteIdSchema.parse(`qt_${body()}`)
}
export function mintHoldId(): HoldId {
  return holdIdSchema.parse(`hd_${body()}`)
}
export function mintPaymentId(): PaymentId {
  return paymentIdSchema.parse(`py_${body()}`)
}
export function mintBookingId(): BookingId {
  return bookingIdSchema.parse(`bk_${body()}`)
}
export function mintServerId(): ServerId {
  return serverIdSchema.parse(`sv_${body()}`)
}
export function mintAllocationId(): AllocationId {
  return allocationIdSchema.parse(`al_${body()}`)
}
export function mintTenantId(): TenantId {
  return tenantIdSchema.parse(`tn_${body()}`)
}
export function mintMemberId(): MemberId {
  return memberIdSchema.parse(`mb_${body()}`)
}
export function mintCatalogId(): CatalogId {
  return catalogIdSchema.parse(`cat_${body()}`)
}
export function mintSnapshotId(): SnapshotId {
  return snapshotIdSchema.parse(`snap_${body()}`)
}
export function mintAuditId(): AuditId {
  return auditIdSchema.parse(`aud_${body()}`)
}
export function mintEventId(): EventId {
  return eventIdSchema.parse(`ev_${body()}`)
}
export function mintRequestId(): RequestId {
  return requestIdSchema.parse(`req_${body()}`)
}
export function mintRunId(): RunId {
  return runIdSchema.parse(`run_${body()}`)
}
export function mintToken(): Token {
  return tokenSchema.parse(`tok_${body()}`)
}
