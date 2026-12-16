import { z } from "zod"

export const NEXUS_CHAT_URL = "https://api.fireworks.ai/inference/v1/chat/completions"

const completionSchema = z
  .object({
    model: z.string().min(1).max(120),
    choices: z
      .array(
        z
          .object({
            message: z
              .object({
                content: z.string(),
              })
              .passthrough(),
          })
          .passthrough(),
      )
      .min(1),
  })
  .passthrough()

export class NexusError extends Error {
  constructor() {
    super("Fireworks Nexus is unavailable.")
    this.name = "NexusError"
  }
}

export function redactSecret(value: string, secret: string): string {
  if (secret.length < 4) return value
  return value.split(secret).join("[redacted]")
}

export async function completeChat(options: {
  apiKey: string
  text: string
  fetchImpl: typeof fetch
}): Promise<{ text: string; responseModel: string }> {
  let response: Response
  try {
    response = await options.fetchImpl(NEXUS_CHAT_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "auto",
        messages: [{ role: "user", content: options.text }],
      }),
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

  const parsed = completionSchema.safeParse(payload)
  const choice = parsed.success ? parsed.data.choices[0] : undefined
  if (!parsed.success || !choice || choice.message.content.length === 0) throw new NexusError()

  return {
    text: redactSecret(choice.message.content, options.apiKey),
    responseModel: redactSecret(parsed.data.model, options.apiKey),
  }
}
