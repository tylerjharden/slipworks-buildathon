# Slipworks

Slipworks rents a game server. A player asks for one, gets a quote, holds the berth for 10 minutes, starts the free trial, and joins when the loopback health check returns ok.

This is the Fireworks Buildathon repository. Five directories split the work.

- `contracts` has the shared API and event schemas.
- `platform` is the control plane. It publishes the catalog, stores tenants, and writes the audit log.
- `fleet` boots servers and opens the join address.
- `marketplace` quotes, holds, and takes payment in Stripe test mode. Only the Stub is sellable.
- `faces` is the Yard and Stage screens.

## Run

Install Node.js 26.15.0 or newer, run `pnpm install`, then run `node scripts/yard.mjs` from the repository root.

`node scripts/yard.mjs` starts the control plane, the fleet, the marketplace, and the yard on http://127.0.0.1:3000. Each launch gets its own new data directory under `.yard-runs` and reads only that directory, so `platform/data`, `fleet/data`, and `marketplace/data` are never deleted. It publishes Stub and uses a loopback process unless `FLEET_HOST` is already set. The sample ask is "6 friends, tonight". The shown price is $2.40. The free trial charge is 0. No card, no API key, and no Docker are required for that path. See `faces/README.md`.

Copy `.env.example` to `.env`. The checks are `pnpm lint`, `pnpm typecheck`, and `pnpm test`.

The control plane starts with `node --env-file=.env platform/src/main.ts`. It listens on 127.0.0.1 port 8787. `GET /health` returns `{"ok":true}`.

The fleet starts with `node --env-file=.env fleet/src/main.ts`. It listens on 127.0.0.1 port 8788. A direct start of `fleet/src/main.ts` uses Docker only when the `docker` command is present. Set `YARD_HOST_URL` and `YARD_HOST_TOKEN` together only when a real host should receive the boot.

Marketplace starts with `node --env-file=.env marketplace/src/main.ts`. It listens on 127.0.0.1 port 8789.

The yard starts with `pnpm --filter @slipworks/faces dev`. Production serving is `YARD_NEXT=start` after `pnpm --filter @slipworks/faces build`.

TypeScript is 6.0.3. typescript-eslint 8.76.0 accepts TypeScript below 6.1.0, so 7.0.2 does not install.

## Prior work

This concept is prior work. The public repository was created on 2026-12-16. It contains no private Slipworks code. It contains no data taken under a third party's terms of service.

## Planes

Read `contracts/README.md` before adding a route. The schemas there are the contract the other directories build against.
