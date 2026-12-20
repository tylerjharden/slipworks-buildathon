import Stripe from "stripe"
import { PortError, type StripePort, type WebhookNotice } from "./ports.ts"

function testPrefix(kind: "sk" | "rk"): string {
  return `${kind}_${"test"}_`
}

export function isTestSecret(secret: string): boolean {
  return secret.startsWith(testPrefix("sk")) || secret.startsWith(testPrefix("rk"))
}

function isDecline(error: unknown): boolean {
  if (error instanceof Stripe.errors.StripeCardError) return true
  if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) return false
  return error.code === "card_declined" || error.code === "authentication_required"
}

function kindOf(type: string): WebhookNotice["kind"] {
  switch (type) {
    case "payment_intent.succeeded":
      return "succeeded"
    case "payment_intent.canceled":
      return "canceled"
    case "payment_intent.payment_failed":
      return "failed"
    default:
      return "other"
  }
}

function meta(metadata: Stripe.Metadata, key: string): string | null {
  const value = metadata[key]
  return typeof value === "string" && value.length > 0 ? value : null
}

function noticeFrom(event: Stripe.Event): WebhookNotice | null {
  if (event.id.length === 0 || event.id.length > 120) return null
  const object = event.data.object
  const base = {
    id: event.id,
    livemode: event.livemode,
    kind: kindOf(event.type),
    paymentIntentId: null,
    amount: null,
    bookingId: null,
    tenantId: null,
  }
  if (object.object !== "payment_intent") return base
  return {
    ...base,
    paymentIntentId: object.id,
    amount: object.amount,
    bookingId: meta(object.metadata, "booking_id"),
    tenantId: meta(object.metadata, "tenant_id"),
  }
}

export function readWebhook(raw: string, signature: string | undefined, secret: string): WebhookNotice | null {
  if (!signature || secret.length === 0) return null
  try {
    return noticeFrom(Stripe.webhooks.constructEvent(raw, signature, secret))
  } catch {
    return null
  }
}

async function cancelQuietly(stripe: Stripe, id: string): Promise<void> {
  try {
    await stripe.paymentIntents.cancel(id)
  } catch {
    return
  }
}

export function stripePort(secret: string): StripePort {
  if (!isTestSecret(secret)) throw new PortError("stripe")
  const stripe = new Stripe(secret)
  return {
    async authorize(input) {
      try {
        const intent = await stripe.paymentIntents.create(
          {
            amount: input.amountCents,
            currency: "usd",
            capture_method: "manual",
            confirm: true,
            payment_method: input.paymentMethod,
            error_on_requires_action: true,
            metadata: {
              booking_id: input.bookingId,
              hold_id: input.holdId,
              tenant_id: input.tenantId,
            },
          },
          { idempotencyKey: input.idempotencyKey },
        )
        if (intent.status === "requires_capture" && intent.id.startsWith("pi_")) return { ok: true, id: intent.id }
        await cancelQuietly(stripe, intent.id)
        return { ok: false }
      } catch (error) {
        if (isDecline(error)) return { ok: false }
        throw new PortError("stripe")
      }
    },
    async capture(input) {
      try {
        const current = await stripe.paymentIntents.retrieve(input.id)
        if (current.status === "succeeded") return
        const intent = await stripe.paymentIntents.capture(input.id, {}, { idempotencyKey: input.idempotencyKey })
        if (intent.status !== "succeeded") throw new PortError("stripe")
      } catch (error) {
        if (error instanceof PortError) throw error
        throw new PortError("stripe")
      }
    },
    async release(input) {
      try {
        const current = await stripe.paymentIntents.retrieve(input.id)
        if (current.status === "canceled") return "canceled"
        if (current.status === "succeeded") {
          await stripe.refunds.create({ payment_intent: input.id }, { idempotencyKey: input.idempotencyKey })
          return "refunded"
        }
        await stripe.paymentIntents.cancel(input.id, {}, { idempotencyKey: input.idempotencyKey })
        return "canceled"
      } catch {
        throw new PortError("stripe")
      }
    },
  }
}
