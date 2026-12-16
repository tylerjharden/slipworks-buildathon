import { createPlane, type Plane } from "./plane.ts"

const store = globalThis as typeof globalThis & { __slipworksPlane?: Plane }

export function getPlane(): Plane {
  if (!store.__slipworksPlane) {
    const raw = Number(process.env.SLIPWORKS_BOOT_STEP_MS ?? 700)
    store.__slipworksPlane = createPlane({
      stepMs: Number.isFinite(raw) && raw > 0 ? raw : 700,
    })
  }
  return store.__slipworksPlane
}
