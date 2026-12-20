import { runtimeRequestSchema, runtimeResponseSchema, type RuntimeRequest, type RuntimeResponse } from "@slipworks/contracts"

export const NEXUS_CHAT_URL = "https://api.fireworks.ai/inference/v1/chat/completions"

export class NexusError extends Error {
  constructor() {
    super("Fireworks Nexus is unavailable.")
    this.name = "NexusError"
  }
}

export type NexusResult = RuntimeResponse & { live: boolean }

export function redactSecret(value: string, secret: string): string {
  if (secret.length < 4) return value
  return value.split(secret).join("[redacted]")
}

export function nexusRequestBody(text: string): { model: "auto"; messages: { role: "user"; content: string }[] } {
  return {
    model: "auto",
    messages: [{ role: "user", content: text }],
  }
}

export async function completeWithFireworks(options: {
  apiKey: string
  text: string
  fetchImpl?: typeof fetch
}): Promise<RuntimeResponse> {
  const fetchImpl = options.fetchImpl ?? fetch
  const started = performance.now()
  let response: Response
  try {
    response = await fetchImpl(NEXUS_CHAT_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(nexusRequestBody(options.text)),
      signal: AbortSignal.timeout(20_000),
    })
  } catch {
    throw new NexusError()
  }
  if (!response.ok) throw new NexusError()
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new NexusError()
  }
  if (typeof payload !== "object" || payload === null) throw new NexusError()
  const record = payload as { model?: unknown; choices?: unknown }
  const choices = Array.isArray(record.choices) ? record.choices : []
  const first = choices[0]
  const message =
    typeof first === "object" && first !== null ? (first as { message?: { content?: unknown } }).message : undefined
  const text = typeof message?.content === "string" ? message.content : ""
  const model = typeof record.model === "string" ? record.model : ""
  if (text.length === 0 || model.length === 0) throw new NexusError()
  return runtimeResponseSchema.parse({
    text: redactSecret(text, options.apiKey),
    latency_ms: Math.max(0, Math.round(performance.now() - started)),
    response_model: redactSecret(model, options.apiKey).slice(0, 120),
  })
}

export async function completeRuntime(
  request: RuntimeRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<NexusResult> {
  const parsed = runtimeRequestSchema.parse(request)
  if (process.env.SLIPWORKS_NEXUS_MODE === "mock") {
    return { text: parsed.input, latency_ms: 1, response_model: "mock", live: false }
  }
  const platform = process.env.SLIPWORKS_PLATFORM_URL
  if (platform) {
    return completeThroughPlatform(platform, parsed, fetchImpl)
  }
  const apiKey = process.env.FIREWORKS_NEXUS_API_KEY ?? ""
  if (apiKey.length > 0) {
    const result = await completeWithFireworks({ apiKey, text: parsed.input, fetchImpl })
    return { ...result, live: true }
  }
  return { text: parsed.input, latency_ms: 1, response_model: "mock", live: false }
}

async function completeThroughPlatform(
  platform: string,
  request: RuntimeRequest,
  fetchImpl: typeof fetch,
): Promise<NexusResult> {
  const token = await platformToken(platform, fetchImpl)
  const started = performance.now()
  const response = await fetchImpl(`${platform}/v1/runtime/complete`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": `nx-${Date.now()}`,
    },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(25_000),
  })
  if (!response.ok) throw new NexusError()
  const body: unknown = await response.json()
  const parsed = runtimeResponseSchema.safeParse(body)
  if (!parsed.success) throw new NexusError()
  return {
    ...parsed.data,
    latency_ms: parsed.data.latency_ms || Math.max(0, Math.round(performance.now() - started)),
    live: true,
  }
}

let cachedPlatformToken: string | null = null

async function platformToken(platform: string, fetchImpl: typeof fetch): Promise<string> {
  if (cachedPlatformToken) return cachedPlatformToken
  const response = await fetchImpl(`${platform}/v1/tenants`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": "faces-platform-tenant",
    },
    body: JSON.stringify({ kind: "player", name: "Yard", owner_label: "yard" }),
  })
  if (!response.ok) throw new NexusError()
  const body: unknown = await response.json()
  const token =
    typeof body === "object" && body !== null && "token" in body && typeof body.token === "string" ? body.token : ""
  if (!token.startsWith("tok_")) throw new NexusError()
  cachedPlatformToken = token
  return token
}
