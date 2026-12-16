import { z } from "zod"
import { serverIdSchema } from "@slipworks/contracts"
import type { FleetName, PoolName } from "./ports.ts"

export const hostSlotSchema = z
  .object({
    server_id: serverIdSchema,
    fleet: z.enum(["yard", "stage"]),
    pool: z.enum(["A", "B"]),
    name: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,80}$/),
    port: z.number().int().min(1024).max(65535),
    world_dir: z.string().min(1).max(400),
  })
  .strict()

export type HostSlot = z.infer<typeof hostSlotSchema>

export type WorldFile = {
  server_id: string
  players: number
}

export interface GameHost {
  restore(slots: readonly HostSlot[]): void
  allocate(input: { server_id: HostSlot["server_id"]; fleet: FleetName; pool: PoolName; world_dir: string }): Promise<HostSlot>
  release(slot: HostSlot): Promise<void>
  ingress(slot: HostSlot): Promise<string>
  pullImage(): Promise<void>
  writeWorld(slot: HostSlot, world: WorldFile): Promise<void>
  start(slot: HostSlot): Promise<void>
  health(slot: HostSlot): Promise<void>
  reap(): Promise<void>
}
