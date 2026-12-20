# Fleet

The fleet boots a paid server and opens its join address. It listens on 127.0.0.1 port 8788.

Start it from the repository root with `node --env-file=.env fleet/src/main.ts`.

`FLEET_PORT` defaults to 8788. `FLEET_DATA_DIR` defaults to `fleet/data`. `SLIPWORKS_PLATFORM_DATA_DIR` points at the control plane state so the fleet can read tenant tokens and the sold stub. Leave `PORT` for the control plane.

A player tenant boots on the yard fleet. A studio tenant boots on the stage fleet. Each fleet has pools A and B. A port, a container name, and a Docker network belong to one fleet.

| Fleet | Pool A | Pool B |
| --- | --- | --- |
| yard | 30000-30031 | 30032-30063 |
| stage | 30100-30131 | 30132-30163 |

The local driver builds `stub:1.4` from `fleet/image`. The base image is pinned to `busybox:1.36.1` so the health server does not float. Docker is the driver unless `YARD_HOST_URL` and `YARD_HOST_TOKEN` are both set. Those two select the yard host client. An empty pair does not contact a host and does not spend money.

The fleet sells the stub only while the control plane lists it as sellable. A missing catalog still boots the stub for a local demo. A paused stub is refused.

The yard host accepts bearer JSON posts.

- `POST /allocate` with `fleet`, `pool`, and `server_id`. The response is `name` and `port`. The port has to sit in that fleet's range.
- `POST /release` with `fleet`, `pool`, and `name`. A 404 means the server is already gone.
- `POST /ingress` with `fleet`, `pool`, `name`, and `port`. The response is `join_address`.
- `POST /image` with `image` set to `stub:1.4`.
- `POST /world` with `name`, `server_id`, and `players`.
- `POST /start` with `name`, `fleet`, and `pool`.
- `POST /health` with `name`. The response is `{"ok":true}`.

`POST /v1/allocations` with intent `reserve` holds capacity. The same route with intent `boot` also needs `payment_id`, `players`, and `ends_at`. The response is the allocation. Poll `GET /v1/servers/{server_id}` until `phase` is `joinable`. That response carries the join address and the password, and only the owning tenant receives it.

The password is stored for that GET. It is not written to `events.jsonl`. `server.joinable` carries the server id and the join address.

Send `Idempotency-Key` on boot. The same key and body replay the stored allocation. A different body returns 409. A failed boot does not store a replay, so the same key can try again.

`POST /v1/allocations/{allocation_id}/release` is safe to call twice. The second call returns the same released allocation. `POST /v1/servers/{server_id}/stop` stops a joinable server and leaves the allocation in place.
