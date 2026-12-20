import { catalogResponseSchema, type CatalogSnapshot } from "@slipworks/contracts"
import { platformUrl } from "./upstream.ts"

export async function loadCatalog(): Promise<{ snapshot: CatalogSnapshot | null; live: boolean }> {
  try {
    const response = await fetch(new URL("/v1/catalog", platformUrl()), { cache: "no-store" })
    if (!response.ok) return { snapshot: null, live: false }
    const body = catalogResponseSchema.parse(await response.json())
    return { snapshot: body.snapshot, live: body.snapshot !== null }
  } catch {
    return { snapshot: null, live: false }
  }
}
