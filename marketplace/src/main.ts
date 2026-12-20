import { fileURLToPath } from "node:url"
import { httpCatalog } from "./catalog.ts"
import { httpFleet } from "./fleet.ts"
import { fireworksNexus, yardNexus } from "./nexus.ts"
import { PortError, type StripePort } from "./ports.ts"
import { fileSessions } from "./session.ts"
import { startMarketplace } from "./server.ts"
import { isTestSecret, stripePort } from "./stripe.ts"

function readPort(value: string | undefined): number {
  const raw = value ?? "8789"
  if (!/^\d+$/.test(raw)) {
    process.stderr.write("MARKET_PORT is invalid\n")
    process.exit(1)
  }
  const port = Number(raw)
  if (port > 65535) {
    process.stderr.write("MARKET_PORT is invalid\n")
    process.exit(1)
  }
  return port
}

function unconfiguredStripe(): StripePort {
  return {
    async authorize() {
      throw new PortError("stripe")
    },
    async capture() {
      throw new PortError("stripe")
    },
    async release() {
      throw new PortError("stripe")
    },
  }
}

const stripeKey = process.env.STRIPE_SECRET_KEY ?? ""
if (stripeKey.length > 0 && !isTestSecret(stripeKey)) {
  process.stderr.write("STRIPE_SECRET_KEY must be a test mode key\n")
  process.exit(1)
}
const nexusKey = process.env.FIREWORKS_NEXUS_API_KEY ?? ""

const dataDir = process.env.SLIPWORKS_MARKET_DATA_DIR ?? fileURLToPath(new URL("../data/", import.meta.url))
const plane = await startMarketplace({
  dataDir,
  port: readPort(process.env.MARKET_PORT),
  deps: {
    now: () => new Date().toISOString(),
    sessions: fileSessions(process.env.SLIPWORKS_PLATFORM_DATA_DIR ?? "platform/data"),
    catalog: httpCatalog(process.env.SLIPWORKS_PLATFORM_URL ?? "http://127.0.0.1:8787"),
    nexus: nexusKey.length > 0 ? fireworksNexus(nexusKey) : yardNexus(),
    fleet: httpFleet(process.env.SLIPWORKS_FLEET_URL ?? "http://127.0.0.1:8788"),
    stripe: stripeKey.length === 0 ? unconfiguredStripe() : stripePort(stripeKey),
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET ?? "",
    paymentMethod: process.env.STRIPE_TEST_PAYMENT_METHOD ?? "pm_card_visa",
    stripeReady: stripeKey.length > 0,
    nexusMode: nexusKey.length > 0 ? "fireworks" : "yard",
  },
})
process.stderr.write(`${JSON.stringify({ message: "listening", url: plane.url })}\n`)
