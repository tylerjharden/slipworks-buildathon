# Faces

Yard and Stage screens. The package is `@slipworks/faces`.

```
pnpm --filter @slipworks/faces dev
```

That serves the yard on port 3000. `SLIPWORKS_NEXUS_MODE=mock` keeps the concierge off the network and answers from the local parser. With the mode unset, the server calls platform `POST /v1/runtime/complete` when `SLIPWORKS_PLATFORM_URL` is set, and otherwise calls Fireworks directly when `FIREWORKS_NEXUS_API_KEY` is set. The browser never sees the key.

`SLIPWORKS_BOOT_STEP_MS` is the mock boot step length. The default is 700.

Catalog rows come from the yard fixture until `SLIPWORKS_PLATFORM_URL` is set. A set URL that fails is shown as an error. It is not replaced by the fixture. Marketplace and fleet URLs are reserved for those planes. Booking, hold, pay, and boot stay on the in-process mock until those routes are ready to take the same contracts.

Extend by one hour and retry boot are faces routes under `/api/desk`. They are not contract routes yet. A stopped server is only reached from joinable, because a stopped server must have every boot step done. A quote that times out before a hold stays `quoted` and the next hold returns 409. The booking schema cannot mark that quote `expired` without a hold.

`price_cents` on the Stub catalog row is the price of a 4 hour window. The yard shows that as $0.60 an hour, so a 4 hour quote is $2.40. Payment capture returns a booking already in `booting` with `server_id`. Join addresses in this mock are `join.example:30000`.

Call platform `POST /v1/runtime/complete` for Fireworks Nexus. That request has no model field. The control plane sends `auto`.

Keep `FIREWORKS_NEXUS_API_KEY` on the server. Do not put it in a browser bundle.

Show the example-values badge on any figure that is not live. Fixture join addresses stay `join.example:30000`. Only the Stub is named. Other catalog rows say `Coming later`.
