# Marketplace

Quotes, holds, and takes payment in Stripe test mode. Only the Stub is sellable.

Start it with `node --env-file=.env marketplace/src/main.ts`. It listens on 127.0.0.1 port 8789.

`GET /health` returns `{"ok":true}`. The quote and payment routes are the `marketplace` tag in `contracts/openapi.json`. `POST /v1/stripe/webhook` is extra. It is not in the OpenAPI file. Stripe calls it with a raw body and a `Stripe-Signature` header.

## Price

The price is the sellable Stub's `price_cents` from `GET /v1/catalog`. A quote does not scale that number by players or by the length of the window. Players must sit inside the catalog minimum and maximum. The window must be longer than zero.

Fireworks Nexus reads the ask and returns `players`, `start_at`, and `end_at`. The quote request has to match that spec. Nexus does not set the price. A caller cannot send a price.

The quote lasts 15 minutes. The hold lasts 10 minutes.

## Pay

`POST /v1/payments` requires `Idempotency-Key`. The same key and body return the stored response. The same key and a different body return 409.

The route authorizes a Stripe test PaymentIntent with manual capture, asks fleet to boot, and captures only after the server is `joinable`. The returned booking is `joinable` and `payment.status` is `captured`. The amount is the quote price. The provider is `stripe_test`.

If boot fails, the PaymentIntent is canceled and the booking is `released`. The response is 409 `conflict`. If the card is declined, the booking stays `held` and the response is 402 `payment_declined`.

`POST /v1/holds/{hold_id}/release` cancels an uncaptured PaymentIntent, or refunds one that already succeeded, and releases the booking. A `joinable` booking cannot be released here.

Stripe webhooks are verified with the webhook secret. A bad signature is rejected. A repeated event id does not change the booking a second time. A live-mode event is ignored.

Set `STRIPE_SECRET_KEY` to a Stripe test-mode secret. A live key is refused at startup. `STRIPE_TEST_PAYMENT_METHOD` defaults to `pm_card_visa`.

## Fleet

Marketplace calls fleet with the player bearer token.

- Hold: `POST /v1/allocations` with `intent: "reserve"`, `pool: "A"`, and `Idempotency-Key` `reserve_` plus the quote id.
- Pay: `POST /v1/allocations` with `intent: "boot"`, plus `payment_id`, `players`, and `ends_at`, then `GET /v1/servers/{server_id}` until `joinable` or `failed`. The wait is 30 seconds. `payment_id` is the id captured after the server is joinable.
- Marketplace does not read the join password into the booking.
- The join password is not stored and not written to the audit log.

A boot failure during payment releases the allocation. A Stripe cancel webhook releases the booking record and does not call fleet, because the player token is not stored.

## Faces

Send `Idempotency-Key` on `POST /v1/payments`. Send `players`, `start_at`, and `end_at` on the quote, and use the same values Nexus read from the ask. There is no card field. The server uses `STRIPE_TEST_PAYMENT_METHOD` in test mode.

A successful pay returns a `joinable` booking. A failed boot returns 409 and a `released` booking. A declined card returns 402 and leaves the booking `held`.
