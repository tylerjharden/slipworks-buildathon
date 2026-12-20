import { defineConfig } from "@playwright/test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))

export default defineConfig({
  testDir: "./e2e",
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:3000",
    trace: "retain-on-failure",
    video: { mode: "on", size: { width: 1280, height: 800 } },
  },
  webServer: {
    command: "node scripts/yard.mjs",
    cwd: root,
    url: "http://127.0.0.1:3000",
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...process.env,
      YARD_NEXT: "start",
      FLEET_HOST: "process",
      FIREWORKS_NEXUS_API_KEY: "",
      STRIPE_SECRET_KEY: "",
    },
  },
})
