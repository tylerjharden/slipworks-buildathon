import { z } from "zod"
import { requestIdSchema } from "./primitives.ts"

export const errorCodes = [
  "invalid",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "catalog_not_sellable",
  "hold_expired",
  "payment_declined",
  "nexus_unavailable",
] as const

export const errorCodeSchema = z.enum(errorCodes)
export type ErrorCode = z.infer<typeof errorCodeSchema>

export const errorSchema = z
  .object({
    error: z
      .object({
        code: errorCodeSchema,
        message: z.string().min(1).max(240),
        request_id: requestIdSchema,
      })
      .strict(),
  })
  .strict()
export type ErrorBody = z.infer<typeof errorSchema>
