import { z } from "zod"
import {
  allocationIdSchema,
  berthSchema,
  catalogIdSchema,
  holdIdSchema,
  instantSchema,
  invitePathSchema,
  joinAddressSchema,
  passwordSchema,
  paymentIdSchema,
  poolSchema,
  serverIdSchema,
  tenantIdSchema,
} from "./primitives.ts"

export const bootStepNames = [
  "reserve_berth",
  "pull_image",
  "write_world",
  "start_process",
  "health_check",
  "open_join",
] as const

export const bootStepNameSchema = z.enum(bootStepNames)
export type BootStepName = z.infer<typeof bootStepNameSchema>

const stepStateSchema = z.enum(["done", "active", "waiting", "failed"])

function stepSchema<const Name extends BootStepName>(name: Name) {
  return z
    .object({
      name: z.literal(name),
      state: stepStateSchema,
      duration_ms: z.number().int().nonnegative().nullable(),
    })
    .strict()
}

export const bootStepsSchema = z.tuple([
  stepSchema("reserve_berth"),
  stepSchema("pull_image"),
  stepSchema("write_world"),
  stepSchema("start_process"),
  stepSchema("health_check"),
  stepSchema("open_join"),
])
export type BootSteps = z.infer<typeof bootStepsSchema>

function durationsMatch(steps: BootSteps): boolean {
  return steps.every((step) => (step.state === "done") === (step.duration_ms !== null))
}

function bootingOrder(steps: BootSteps): boolean {
  const activeAt = steps.findIndex((step) => step.state === "active")
  if (activeAt < 0) return false
  return steps.every((step, index) => {
    if (index < activeAt) return step.state === "done"
    if (index === activeAt) return step.state === "active"
    return step.state === "waiting"
  })
}

function failedOrder(steps: BootSteps): boolean {
  const failedAt = steps.findIndex((step) => step.state === "failed")
  if (failedAt < 0) return false
  return steps.every((step, index) => {
    if (index < failedAt) return step.state === "done"
    if (index === failedAt) return step.state === "failed"
    return step.state === "waiting"
  })
}

function allDone(steps: BootSteps): boolean {
  return steps.every((step) => step.state === "done")
}

const serverCore = {
  id: serverIdSchema,
  tenant_id: tenantIdSchema,
  hold_id: holdIdSchema,
  payment_id: paymentIdSchema,
  catalog_entry_id: catalogIdSchema,
  pool: poolSchema,
  berth: berthSchema,
  players_online: z.number().int().nonnegative(),
  players_max: z.number().int().min(1).max(64),
  idle_stop_minutes: z.number().int().min(1).max(180),
  ends_at: instantSchema,
  steps: bootStepsSchema,
}

const failureSchema = z
  .object({
    step: bootStepNameSchema,
    message: z.string().min(1).max(240),
  })
  .strict()

export const serverSchema = z.discriminatedUnion("phase", [
  z
    .object({
      phase: z.literal("booting"),
      ...serverCore,
      join_address: z.null(),
      password: z.null(),
      invite_path: z.null(),
      failure: z.null(),
    })
    .strict()
    .refine((server) => server.players_online <= server.players_max)
    .refine((server) => bootingOrder(server.steps) && durationsMatch(server.steps)),
  z
    .object({
      phase: z.literal("joinable"),
      ...serverCore,
      join_address: joinAddressSchema,
      password: passwordSchema,
      invite_path: invitePathSchema,
      failure: z.null(),
    })
    .strict()
    .refine((server) => server.players_online <= server.players_max)
    .refine((server) => allDone(server.steps) && durationsMatch(server.steps)),
  z
    .object({
      phase: z.literal("failed"),
      ...serverCore,
      join_address: z.null(),
      password: z.null(),
      invite_path: z.null(),
      failure: failureSchema,
    })
    .strict()
    .refine((server) => server.players_online <= server.players_max)
    .refine(
      (server) =>
        failedOrder(server.steps) &&
        durationsMatch(server.steps) &&
        server.failure.step === server.steps.find((step) => step.state === "failed")?.name,
    ),
  z
    .object({
      phase: z.literal("stopped"),
      ...serverCore,
      join_address: joinAddressSchema.nullable(),
      password: z.null(),
      invite_path: invitePathSchema.nullable(),
      failure: z.null(),
    })
    .strict()
    .refine((server) => server.players_online <= server.players_max)
    .refine((server) => allDone(server.steps) && durationsMatch(server.steps)),
])
export type Server = z.infer<typeof serverSchema>

export const allocationSchema = z.discriminatedUnion("state", [
  z
    .object({
      id: allocationIdSchema,
      tenant_id: tenantIdSchema,
      catalog_entry_id: catalogIdSchema,
      hold_id: holdIdSchema,
      pool: poolSchema,
      intent: z.literal("reserve"),
      state: z.literal("reserved"),
      server_id: z.null(),
    })
    .strict(),
  z
    .object({
      id: allocationIdSchema,
      tenant_id: tenantIdSchema,
      catalog_entry_id: catalogIdSchema,
      hold_id: holdIdSchema,
      pool: poolSchema,
      intent: z.literal("boot"),
      state: z.literal("booting"),
      server_id: serverIdSchema,
    })
    .strict(),
  z
    .object({
      id: allocationIdSchema,
      tenant_id: tenantIdSchema,
      catalog_entry_id: catalogIdSchema,
      hold_id: holdIdSchema,
      pool: poolSchema,
      intent: z.enum(["reserve", "boot"]),
      state: z.literal("released"),
      server_id: z.null(),
    })
    .strict(),
])
export type Allocation = z.infer<typeof allocationSchema>

const allocationTarget = {
  hold_id: holdIdSchema,
  catalog_entry_id: catalogIdSchema,
  pool: poolSchema,
}

export const createAllocationRequestSchema = z.discriminatedUnion("intent", [
  z
    .object({
      ...allocationTarget,
      intent: z.literal("reserve"),
    })
    .strict(),
  z
    .object({
      ...allocationTarget,
      intent: z.literal("boot"),
      payment_id: paymentIdSchema,
      players: z.number().int().min(1).max(64),
      ends_at: instantSchema,
      idle_stop_minutes: z.number().int().min(1).max(180).optional(),
    })
    .strict(),
])
export type CreateAllocationRequest = z.infer<typeof createAllocationRequestSchema>
