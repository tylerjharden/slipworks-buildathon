import { bootStepNames, bootStepsSchema, type BootStepName, type BootSteps } from "@slipworks/contracts"

export function initialSteps(): BootSteps {
  return bootStepsSchema.parse(
    bootStepNames.map((name, index) => ({
      name,
      state: index === 0 ? "active" : "waiting",
      duration_ms: null,
    })),
  )
}

export function activeStep(steps: BootSteps): BootStepName | null {
  const found = steps.find((step) => step.state === "active")
  return found ? found.name : null
}

export function completeActive(steps: BootSteps, name: BootStepName, durationMs: number): BootSteps {
  const activeAt = steps.findIndex((step) => step.state === "active")
  const current = activeAt < 0 ? undefined : steps[activeAt]
  if (!current || current.name !== name) {
    throw new Error("boot step is out of order")
  }
  const next = steps.map((step, index) => {
    if (index === activeAt) return { name: step.name, state: "done" as const, duration_ms: durationMs }
    if (index === activeAt + 1) return { name: step.name, state: "active" as const, duration_ms: null }
    return { name: step.name, state: step.state, duration_ms: step.duration_ms }
  })
  return bootStepsSchema.parse(next)
}

export function failActive(steps: BootSteps, name: BootStepName): BootSteps {
  const activeAt = steps.findIndex((step) => step.state === "active")
  const current = activeAt < 0 ? undefined : steps[activeAt]
  if (!current || current.name !== name) {
    throw new Error("boot step is out of order")
  }
  const next = steps.map((step, index) => {
    if (index === activeAt) return { name: step.name, state: "failed" as const, duration_ms: null }
    return { name: step.name, state: step.state, duration_ms: step.duration_ms }
  })
  return bootStepsSchema.parse(next)
}

export function stepsDone(steps: BootSteps): boolean {
  return steps.every((step) => step.state === "done")
}
