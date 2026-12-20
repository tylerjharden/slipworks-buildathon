# Faces

Yard and Stage screens. The package is `@slipworks/faces`.

## Clean start

With Node.js 26.15.0 or newer, from the repository root:

```
pnpm install
node scripts/yard.mjs
```

Open http://127.0.0.1:3000. Stop it with Ctrl-C. Each launch gets its own new data directory and starts from an empty catalog; the repository's `platform/data`, `fleet/data`, and `marketplace/data` are never touched.

No account and no API key are required. The script creates a studio, publishes the Stub catalog, and uses a loopback process unless `FLEET_HOST` is already set.

The sample ask "6 friends, tonight" is already on the screen. Quote it, hold the berth for 10 minutes, take the free trial, check the loopback health address, and join when it returns ok. That path needs no card and no Docker.

The shown price is $2.40. The free trial charge is 0. It quotes the catalog price, holds the berth, and boots Stub. Stripe runs only when `STRIPE_SECRET_KEY` is a test key (`sk_test_`). A live key is ignored. The pay button does not send a card number. With no test key it returns an error and leaves the trial available.

A direct start of `fleet/src/main.ts` uses Docker only when the `docker` command is present.

When `FIREWORKS_NEXUS_API_KEY` is unset, the quote is read from the JSON window in the ask. The yard says that Fireworks Nexus did not run. When the key is set, marketplace sends that window to Fireworks model `auto`. The yard does not invent a Nexus call.

The session price is the catalog price, 240 cents for Stub. A different window does not change it.

Only Stub can be booked. Other rows stay "Coming later".

Production serving is `YARD_NEXT=start` after `pnpm --filter @slipworks/faces build`.
