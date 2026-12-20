import { expect, test } from "@playwright/test"

const shots = "/opt/cursor/artifacts"

test("a player quotes, trials, joins, and stops Stub", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "It rents the server for you." })).toBeVisible()
  await expect(page.getByText("$2.40 session")).toBeVisible()
  await expect(page.getByText("Coming later").first()).toBeVisible()
  await page.screenshot({ path: `${shots}/yard-desktop.png`, fullPage: true })

  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: `${shots}/yard-mobile.png`, fullPage: true })
  await page.setViewportSize({ width: 1280, height: 800 })

  await page.goto("/concierge?q=6%20friends%2C%20tonight")
  await expect(page.getByRole("link", { name: /Fireworks Nexus did not run/ })).toBeVisible()
  await expect(page.getByText("$2.40").first()).toBeVisible()
  await expect(page.getByRole("link", { name: "Review quote" })).toBeVisible()
  await page.screenshot({ path: `${shots}/quote-desktop.png`, fullPage: true })

  await page.getByRole("link", { name: "Review quote" }).click()
  await expect(page.getByText("does not change with the length of the window")).toBeVisible()
  const held = page.waitForResponse((response) => response.url().includes("/api/v1/holds") && response.request().method() === "POST")
  await page.getByRole("button", { name: "Hold for 10 min" }).click()
  const holdBody = (await (await held).json()) as { hold?: { id?: string } }
  const holdId = holdBody.hold?.id
  expect(holdId).toBeTruthy()
  await expect(page.getByText("Nothing charged yet")).toBeVisible()
  await page.getByRole("button", { name: "Continue to checkout" }).click()

  await page.getByRole("button", { name: /Pay .* with Stripe test/ }).click()
  await expect(page.getByText("Stripe test mode is unavailable")).toBeVisible()
  await page.screenshot({ path: `${shots}/checkout-desktop.png`, fullPage: true })

  await page.getByRole("button", { name: "Start free trial" }).click()
  await expect(page.getByRole("heading", { name: "Ready to join" })).toBeVisible()
  const address = (await page.locator("body").innerText()).match(/127\.0\.0\.1:\d+/)?.[0]
  expect(address).toBeTruthy()
  const health = await fetch(`http://${address}/health`)
  expect(health.status).toBe(200)
  expect((await health.text()).trim()).toBe("ok")
  await page.screenshot({ path: `${shots}/join-desktop.png`, fullPage: true })

  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: `${shots}/join-mobile.png`, fullPage: true })
  await page.setViewportSize({ width: 1280, height: 800 })

  const replay = await page.request.post("/api/desk/checkout", {
    data: { hold_id: holdId, mode: "trial", idempotency_key: `trial-${holdId}` },
  })
  expect(replay.ok()).toBeTruthy()
  const replayBody = (await replay.json()) as { server_id?: string; charge_cents?: number }
  expect(replayBody.charge_cents).toBe(0)
  expect(replayBody.server_id).toBeTruthy()

  await page.getByRole("button", { name: "Stop" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Stop" }).click()
  await expect(page.getByRole("heading", { name: "Stopped" })).toBeVisible()
  await expect(fetch(`http://${address}/health`)).rejects.toThrow()

  await page.goto("/concierge")
  await page.getByRole("button", { name: "Just me, test a world" }).click()
  await expect(page.getByText("Just you.")).toBeVisible()
  await expect(page.getByText("$2.40").first()).toBeVisible()

  await page.goto("/concierge?q=Book%20lane-d%20for%204%20players%20tonight")
  await expect(page.getByText("That berth is not on sale.").first()).toBeVisible()
  await expect(page.getByRole("link", { name: "Review quote" })).toHaveCount(0)
  await page.screenshot({ path: `${shots}/unavailable-desktop.png`, fullPage: true })
  const video = page.video()
  await page.close()
  if (video) await video.saveAs(`${shots}/yard-rehearsal.webm`)
})
