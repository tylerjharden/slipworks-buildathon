import { expect, test } from "@playwright/test"

const shots = "/opt/cursor/artifacts"

test("ask, quote, pay, boot, and join", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto("/concierge")
  await expect(page.getByRole("heading", { name: "Ask for the server" })).toBeVisible()
  await expect(page.getByText("Say who is playing and when.")).toBeVisible()
  await page.screenshot({ path: `${shots}/concierge-empty.png`, fullPage: true })

  await page.goto("/")
  await expect(page.getByRole("heading", { name: "It rents the server for you." })).toBeVisible()
  await page.screenshot({ path: `${shots}/yard.png`, fullPage: true })

  await page.getByRole("link", { name: "Get a quote" }).click()
  await expect(page.getByRole("button", { name: "Hold for 10 min" })).toBeVisible()
  await expect(page.getByText("Six players, tonight")).toBeVisible()
  await expect(page.getByText("$2.40").first()).toBeVisible()
  await page.screenshot({ path: `${shots}/concierge-quote.png`, fullPage: true })

  await page.getByRole("link", { name: "Review quote" }).click()
  await expect(page.getByRole("heading", { name: "Crew 6, tonight" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Hold for 10 min" })).toBeVisible()
  await page.screenshot({ path: `${shots}/book-quote.png`, fullPage: true })

  await page.getByRole("button", { name: "Hold for 10 min" }).click()
  await expect(page.getByText("Berth held")).toBeVisible()
  await expect(page.getByText("Berth 01 reserved in Pool A")).toBeVisible()
  await page.screenshot({ path: `${shots}/book-hold.png`, fullPage: true })

  await page.getByRole("button", { name: "Continue to checkout" }).click()
  await page.getByLabel("Email for receipt").fill("you@example.com")
  await page.getByLabel("Card number").fill("4242424242424242")
  await page.getByLabel("Expiry").fill("12 / 28")
  await page.getByLabel("CVC").fill("123")
  await page.screenshot({ path: `${shots}/book-pay.png`, fullPage: true })
  await page.getByRole("button", { name: "Pay $2.40 and boot" }).click()

  await expect(page.getByRole("heading", { name: "Getting it ready" })).toBeVisible()
  await expect(page.getByText("join.example:30000")).toHaveCount(0)
  await page.screenshot({ path: `${shots}/boot.png`, fullPage: true })

  await expect(page.getByRole("heading", { name: "Ready to join" })).toBeVisible()
  await expect(page.getByText("join.example:30000")).toBeVisible()
  await page.screenshot({ path: `${shots}/join.png`, fullPage: true })
  const joinUrl = page.url()

  await page.getByRole("link", { name: "Servers" }).click()
  await expect(page.getByRole("heading", { name: "Your servers" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Open" })).toBeVisible()
  await page.screenshot({ path: `${shots}/servers.png`, fullPage: true })

  await page.goto("/runs/example")
  await expect(page.getByRole("heading", { name: "Ask to joinable" })).toBeVisible()
  await expect(page.getByText("Example values")).toBeVisible()
  await page.getByRole("button", { name: "System only" }).click()
  await expect(page.getByText("You review")).toHaveCount(0)
  await page.screenshot({ path: `${shots}/timing-example.png`, fullPage: true })

  await page.goto("/stage")
  await expect(page.getByRole("heading", { name: "Example Studio" })).toBeVisible()
  await expect(page.getByText("join.example:30000").first()).toBeVisible()
  await page.screenshot({ path: `${shots}/stage.png`, fullPage: true })

  await page.goto("/account")
  await expect(page.getByRole("heading", { name: "You" })).toBeVisible()
  await page.screenshot({ path: `${shots}/account.png`, fullPage: true })

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/concierge")
  await expect(page.getByRole("heading", { name: "Ask for the server" })).toBeVisible()
  await page.screenshot({ path: `${shots}/concierge-mobile.png`, fullPage: true })

  await page.goto(joinUrl)
  await expect(page.getByRole("heading", { name: "Ready to join" })).toBeVisible()
  await expect(page.getByText("join.example:30000")).toBeVisible()
  await page.screenshot({ path: `${shots}/join-mobile.png`, fullPage: true })
})
