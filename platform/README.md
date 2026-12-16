# Platform

The control plane listens on 127.0.0.1 port 8787.

```
node --env-file=.env platform/src/main.ts
```

`PORT` defaults to 8787. `SLIPWORKS_DATA_DIR` defaults to `platform/data`. That directory is gitignored. It holds tenant token hashes, the catalog snapshot, and the audit log.

A studio owner publishes the catalog with `POST /v1/catalog/publish`. A player token cannot publish. `GET /v1/catalog` and `GET /health` are public.

Three gates run on each candidate. Source checks provenance. Shape checks `candidateSchema`. Sale lets only the open Stub with image `stub:1.4` be sold. A paused Stub stays in the catalog as paused. Other rows that pass source and shape are published as not sold, with price, currency, boot time, image, and player counts cleared. Rejected sources, local notes, bad shapes, incomplete Stubs, and duplicate slugs are omitted.

Catalog entry ids are `cat_` plus the first 32 hex characters of the SHA-256 of the slug. Other planes should copy `id` from `GET /v1/catalog`. Snapshot ids are `snap_` plus the first 32 hex characters of the SHA-256 of the published rows, so a republish of the same rows keeps the snapshot id.

`POST /v1/runtime/complete` sends model `auto` to `https://api.fireworks.ai/inference/v1/chat/completions`. The key is `FIREWORKS_NEXUS_API_KEY`. The audit line records the purpose and the latency. It does not record the prompt or the key.

`GET /v1/audit` returns this plane's records for the calling tenant. Payment and boot history is the event stream, not this log.

Send `Idempotency-Key` on publish, tenant create, and runtime complete. The same key and body return the stored response. A different body with the same key returns `conflict`. A replay of tenant create returns the same token, and that token is stored with the key under `SLIPWORKS_DATA_DIR`. Treat the key as private.

Set `SLIPWORKS_RECORD_NEXUS=1` with `FIREWORKS_NEXUS_API_KEY` present to record one live completion at `platform/proof/nexus-call.json`. The file stores the routed model and the latency. It does not store the prompt or the key.
