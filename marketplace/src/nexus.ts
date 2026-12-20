import { z } from "zod"
import { NexusError, SpecError, type NexusPort } from "./ports.ts"
import { parseServerSpec } from "./order.ts"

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

function redactSecret(value: string, secret: string): string {
  if (secret.length < 4) return value
  return value.split(secret).join("[redacted]")
}

function prompt(askText: string): string {
  return [
    "Reply with one JSON object and no other text.",
    "The keys are players, start_at, and end_at.",
    "players is an integer.",
    "start_at and end_at are UTC timestamps.",
    "Copy the player count and the start and end from the request.",
    "Do not include a price.",
    "",
    "Request:",
    askText,
  ].join("\n")
}

export function yardNexus(): NexusPort {
  return {
    async readSpec(askText) {
      const spec = parseServerSpec(askText)
      if (!spec) throw new SpecError()
      return spec
    },
  }
}

export function fireworksNexus(apiKey: string, fetchImpl: typeof fetch = fetch): NexusPort {
  return {
    async readSpec(askText) {
      if (apiKey.length === 0) throw new NexusError()
      let response: Response
      try {
        response = await fetchImpl(NEXUS_CHAT_URL, {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: "auto",
            messages: [{ role: "user", content: prompt(askText) }],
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

      const text = redactSecret(choice.message.content, apiKey)
      const spec = parseServerSpec(text)
      if (!spec) throw new SpecError()
      return spec
    },
  }
}
