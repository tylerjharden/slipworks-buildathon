# Platform

The control plane. This directory does not run a server yet.

It publishes the catalog, stores tenants, and appends the audit log. Those routes are tagged `platform` in `contracts/openapi.json`.

Catalog rows come from public fixtures. Three gates decide each row. Source checks provenance. Shape checks `candidateSchema`. Sale lets only the open Stub be sold.

`GET /v1/audit` returns this plane's own records. Payment and boot events use `eventSchema`. They are not rows in this log.

The Fireworks Nexus key stays in `FIREWORKS_NEXUS_API_KEY`. The runtime route sends model `auto`. Callers cannot choose a model.
