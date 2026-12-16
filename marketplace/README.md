# Marketplace

Quotes, holds, and takes payment in Stripe test mode. This directory is not a workspace package yet.

Implement the routes tagged `marketplace` in `contracts/openapi.json`. The suggested local port is 8789.

The client cannot set the price or the charge amount. Read the price from the published catalog. Only a catalog entry with status `sellable` can be quoted. The quote schema allows the slug `stub` only.

A hold lasts at most 10 minutes. The payment provider is `stripe_test` only. Do not add a live Stripe mode.

A declined card keeps the hold. Respond with error code `payment_declined`.

Use `Idempotency-Key` on `POST /v1/payments`. Store that key on the payment as `idempotency_key`.
