import { z } from "zod"

export const healthSchema = z.object({ ok: z.literal(true) }).strict()
export type Health = z.infer<typeof healthSchema>
