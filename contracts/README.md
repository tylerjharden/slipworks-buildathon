# Contracts

`@slipworks/contracts` is the source for the HTTP API and the cross-plane events. Zod schemas are the source. `openapi.json` is generated from them. `pnpm test` fails when the file is stale. Regenerate it with `pnpm openapi`.

Import the package from Node.js 26. The export points at TypeScript source, which Node loads with type stripping.

## Wire rules

Ids look like `ask_` plus 32 lowercase hex characters. Prefixes are `ask`, `qt`, `hd`, `py`, `bk`, `sv`, `al`, `tn`, `mb`, `cat`, `snap`, `aud`, `ev`, `req`, `run`, and `tok`.

Money is integer cents in `price_cents` or `amount_cents`. Currency is `USD`. Timestamps use `YYYY-MM-DDTHH:mm:ss.sssZ`.

A caller cannot set a price. `POST /v1/quotes` takes the ask, the player count, and the window. `POST /v1/payments` takes the hold id. The server copies the amount from the quote.

A hold lasts at most 10 minutes. Payment `provider` is `stripe_test` only.

`POST /v1/runtime/complete` has no `model` field. The control plane sends `auto` to `https://api.fireworks.ai/inference/v1/chat/completions`.

## Catalog

A candidate is published only when the source gate and the shape gate pass.

- Source passes for `first_party` with license `slipworks-first-party`, or for `public_record` with an `https` URL and one of `CC0-1.0`, `CC-BY-4.0`, `MIT`, `Apache-2.0`. Kind `rejected` fails.
- Shape is `candidateSchema`. Labels are `Stub` or `Coming later`. The Stub slug is `stub` and the monogram is `ST`.
- Sale passes only for an open Stub with image `stub:1.4`, a positive price, and a boot time. That row is `sellable`. The same Stub with `availability: "paused"` is `paused`. Any other row that passed source and shape is `not_sold`, and the published row has a null price. A Stub that is missing a sellable field is omitted.

`not_sold` rows use the label `Coming later`. A snapshot id is `snap_` plus the first 32 hex characters of `content_hash`.

## Routes

The `platform` tag is served by the control plane on port 8787.

- `GET /health`
- `GET /v1/catalog`
- `POST /v1/catalog/publish`
- `POST /v1/tenants`
- `GET /v1/tenants/{tenant_id}`
- `GET /v1/audit`
- `POST /v1/runtime/complete`

The `marketplace` tag is the quote, hold, and payment API. Suggested local port is 8789.

- `POST /v1/asks` returns an ask.
- `POST /v1/quotes`, `POST /v1/holds`, `POST /v1/holds/{hold_id}/release`, and `POST /v1/payments` return a booking.
- `GET /v1/bookings/{booking_id}` returns a booking.

A declined card stays on the hold. Return the error code `payment_declined`. Do not move the booking to `captured`.

The `fleet` tag boots the server. Suggested local port is 8788.

- `POST /v1/allocations` with `intent: "reserve"` sends `hold_id`, `catalog_entry_id`, and `pool`.
- `POST /v1/allocations` with `intent: "boot"` sends those fields plus `payment_id`, `players`, and `ends_at`. `idle_stop_minutes` is optional and defaults to 30 in the fleet. A reserve body is unchanged.
- `POST /v1/allocations/{allocation_id}/release`
- `GET /v1/servers/{server_id}`
- `POST /v1/servers/{server_id}/stop`

Boot step names, in order, are `reserve_berth`, `pull_image`, `write_world`, `start_process`, `health_check`, and `open_join`.

## Booking transitions

`canTransition` is the allowed edge list.

`quoted` goes to `held` or `expired`. `held` goes to `captured`, `expired`, or `released`. `captured` goes to `booting`. `booting` goes to `joinable` or `boot_failed`. `boot_failed` goes to `booting` or `stopped`. `joinable` goes to `stopped`.

## Events

`eventSchema` is the cross-plane record. `server.joinable` carries `server_id` and `join_address` only. The join password is on `GET /v1/servers/{server_id}` for the owning tenant. Do not put the password on an event.

`GET /v1/audit` is the control plane log. It records `tenant.create`, `catalog.publish`, and `runtime.complete`. It does not record payments or boot steps.

## Call order

1. Faces creates a tenant, then sends the ask text to `POST /v1/runtime/complete` and to `POST /v1/asks`.
2. Marketplace reads `GET /v1/catalog` and creates a quote. Only a `sellable` Stub can be quoted.
3. Marketplace creates a hold and calls fleet `POST /v1/allocations` with `intent: "reserve"`.
4. Marketplace captures payment, then calls fleet `POST /v1/allocations` with `intent: "boot"`, the captured `payment_id`, the quoted `players`, and the quoted `ends_at`.
5. Faces reads `GET /v1/servers/{server_id}` until `phase` is `joinable`.

Send `Idempotency-Key` on publish, tenant create, runtime complete, payment, and allocation.
