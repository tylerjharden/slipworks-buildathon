# Faces

Yard and Stage screens. The package is `@slipworks/faces`.

## Clean start

From the repository root, with Node.js 26.15.0 or newer:

```
pnpm install
node scripts/yard.mjs
```

Open http://127.0.0.1:3000. Stop it with Ctrl-C. Each launch gets its own new data directory and starts from an empty catalog; the repository's `platform/data`, `fleet/data`, and `marketplace/data` are never touched.

No account and no API key are required. The script creates a studio, publishes the Stub catalog, and boots Stub as a loopback process. Set `FLEET_HOST=docker` before the command only when Docker should boot the stub image instead.

The sample ask "6 friends, tonight" is already on the screen. Quote it, hold the berth, take the free trial, check the loopback health address, then stop the server. That path needs no card and no Docker.

The free trial charges nothing. It quotes the catalog price, holds the berth, and boots Stub. Stripe runs only when `STRIPE_SECRET_KEY` is a test key (`sk_test_`). A live key is ignored. The pay button does not send a card number. With no test key it returns an error and leaves the trial available.

When `FIREWORKS_NEXUS_API_KEY` is unset, the quote is read from the JSON window in the ask. The yard says that Fireworks Nexus did not run. When the key is set, marketplace sends that window to Fireworks model `auto`. The yard does not invent a Nexus call.

The session price is the catalog price, 240 cents for Stub. A different window does not change it.

Only Stub can be booked. Other rows stay "Coming later".

`YARD_NEXT=start` serves a production build. Run `pnpm --filter @slipworks/faces build` first.
