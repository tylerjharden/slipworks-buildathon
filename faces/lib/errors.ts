import type { ErrorCode } from "@slipworks/contracts"

export class PlaneError extends Error {
  readonly status: number
  readonly code: ErrorCode

  constructor(status: number, code: ErrorCode, message: string) {
    super(message)
    this.name = "PlaneError"
    this.status = status
    this.code = code
  }
}
