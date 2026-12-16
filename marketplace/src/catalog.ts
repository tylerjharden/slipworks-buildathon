import { catalogResponseSchema } from "@slipworks/contracts"
import { PortError, type CatalogPort } from "./ports.ts"

export function httpCatalog(baseUrl: string, fetchImpl: typeof fetch = fetch): CatalogPort {
  return {
    async sellableStub() {
      let response: Response
      try {
        response = await fetchImpl(new URL("/v1/catalog", baseUrl), { signal: AbortSignal.timeout(10_000) })
      } catch {
        throw new PortError("catalog")
      }
      if (!response.ok) throw new PortError("catalog")
      let payload: unknown
      try {
        payload = await response.json()
      } catch {
        throw new PortError("catalog")
      }
      const parsed = catalogResponseSchema.safeParse(payload)
      if (!parsed.success) throw new PortError("catalog")
      const snapshot = parsed.data.snapshot
      if (!snapshot) return null
      const entry = snapshot.entries.find((item) => item.status === "sellable")
      return entry ?? null
    },
  }
}
