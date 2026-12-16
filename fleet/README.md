# Fleet

Boots a server and opens the join address. This directory is not a workspace package yet.

Implement the routes tagged `fleet` in `contracts/openapi.json`. The suggested local port is 8788.

Allocate and release are scoped by tenant. Pools are `A` and `B`. Boot step names are `reserve_berth`, `pull_image`, `write_world`, `start_process`, `health_check`, and `open_join`, in that order.

Fixture join addresses stay `join.example:30000`. Do not put the join password on `server.joinable` events. Return it only from `GET /v1/servers/{server_id}` for the owning tenant.

The sellable image is `stub:1.4`. Other berths are not sold.
