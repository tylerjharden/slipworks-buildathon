export function platformUrl(): string {
  return process.env.SLIPWORKS_PLATFORM_URL ?? "http://127.0.0.1:8787"
}

export function marketplaceUrl(): string {
  return process.env.SLIPWORKS_MARKETPLACE_URL ?? "http://127.0.0.1:8789"
}

export function fleetUrl(): string {
  return process.env.SLIPWORKS_FLEET_URL ?? "http://127.0.0.1:8788"
}

export async function authed(url: string | URL, token: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers)
  headers.set("authorization", `Bearer ${token}`)
  return fetch(url, { ...init, headers, cache: "no-store" })
}

export async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return null
  return JSON.parse(text) as unknown
}
