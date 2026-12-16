import { z } from "zod"

export const runtimePurposeSchema = z.enum(["ping", "catalog_note"])

export const runtimeRequestSchema = z
  .object({
    purpose: runtimePurposeSchema,
    input: z.string().min(1).max(4_000),
  })
  .strict()
export type RuntimeRequest = z.infer<typeof runtimeRequestSchema>

export const runtimeResponseSchema = z
  .object({
    text: z.string().min(1),
    latency_ms: z.number().int().nonnegative(),
    response_model: z.string().min(1).max(120),
  })
  .strict()
export type RuntimeResponse = z.infer<typeof runtimeResponseSchema>
