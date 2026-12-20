import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { mintHoldId, mintMemberId, mintPaymentId, mintTenantId, mintToken, serverSchema } from "@slipworks/contracts"
import { stubCatalogId } from "../src/catalog.ts"
import { createProcessHost } from "../src/process-host.ts"
import { startFleet } from "../src/server.ts"

test("a loopback process serves health and stops", { timeout: 30_000 }, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "slipworks-process-"))
  const token = mintToken()
  const fleet = await startFleet({
    dataDir,
    port: 0,
    host: createProcessHost(),
    sessions: [{ token, tenantId: mintTenantId(), memberId: mintMemberId(), kind: "player" }],
    sold: { id: stubCatalogId(), berth: "01", playersMax: 8 },
  })
  try {
    const body = {
      intent: "boot",
      hold_id: mintHoldId(),
      catalog_entry_id: stubCatalogId(),
      pool: "A",
      payment_id: mintPaymentId(),
      players: 2,
      ends_at: new Date(Date.now() + 3_600_000).toISOString(),
    }
    const first = await fetch(`${fleet.url}/v1/allocations`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": "boot-once" },
      body: JSON.stringify(body),
    })
    assert.equal(first.status, 200)
    const second = await fetch(`${fleet.url}/v1/allocations`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": "boot-once" },
      body: JSON.stringify(body),
    })
    assert.equal(second.status, 200)
    const allocation = (await first.json()) as { server_id: string }
    assert.equal(((await second.json()) as { server_id: string }).server_id, allocation.server_id)
    const seen = await fetch(`${fleet.url}/v1/servers/${allocation.server_id}`, {
      headers: { authorization: `Bearer ${token}` },
    })
    const server = serverSchema.parse(await seen.json())
    assert.equal(server.phase, "joinable")
    if (server.phase !== "joinable") return
    assert.match(server.join_address, /^127\.0\.0\.1:\d+$/)
    const health = await fetch(`http://${server.join_address}/health`)
    assert.equal(health.status, 200)
    assert.equal((await health.text()).trim(), "ok")
    const stopped = await fetch(`${fleet.url}/v1/servers/${server.id}/stop`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: "{}",
    })
    assert.equal(stopped.status, 200)
    assert.equal(serverSchema.parse(await stopped.json()).phase, "stopped")
    await assert.rejects(fetch(`http://${server.join_address}/health`))
  } finally {
    await fleet.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})
