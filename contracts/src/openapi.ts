import { z } from "zod"
import { auditListSchema } from "./audit.ts"
import {
  askSchema,
  bookingSchema,
  createAskRequestSchema,
  createHoldRequestSchema,
  createPaymentRequestSchema,
  createQuoteRequestSchema,
} from "./booking.ts"
import {
  catalogResponseSchema,
  catalogSnapshotSchema,
  publishRequestSchema,
  publishResponseSchema,
} from "./catalog.ts"
import { errorSchema } from "./errors.ts"
import { allocationSchema, createAllocationRequestSchema, serverSchema } from "./fleet.ts"
import { healthSchema } from "./health.ts"
import { eventSchema } from "./events.ts"
import { runtimeRequestSchema, runtimeResponseSchema } from "./runtime.ts"
import { createTenantRequestSchema, createTenantResponseSchema, tenantViewSchema } from "./tenancy.ts"

const namedSchemas = {
  Health: healthSchema,
  Error: errorSchema,
  CatalogSnapshot: catalogSnapshotSchema,
  CatalogResponse: catalogResponseSchema,
  PublishRequest: publishRequestSchema,
  PublishResponse: publishResponseSchema,
  CreateTenantRequest: createTenantRequestSchema,
  CreateTenantResponse: createTenantResponseSchema,
  TenantView: tenantViewSchema,
  AuditList: auditListSchema,
  Ask: askSchema,
  RuntimeRequest: runtimeRequestSchema,
  RuntimeResponse: runtimeResponseSchema,
  CreateAskRequest: createAskRequestSchema,
  CreateQuoteRequest: createQuoteRequestSchema,
  CreateHoldRequest: createHoldRequestSchema,
  CreatePaymentRequest: createPaymentRequestSchema,
  Booking: bookingSchema,
  CreateAllocationRequest: createAllocationRequestSchema,
  Allocation: allocationSchema,
  Server: serverSchema,
  Event: eventSchema,
} as const

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function componentSchemas(): Record<string, unknown> {
  const schemas: Record<string, unknown> = {}
  for (const [name, schema] of Object.entries(namedSchemas)) {
    const raw: unknown = z.toJSONSchema(schema)
    if (!isObject(raw)) {
      throw new Error(`OpenAPI schema ${name} was not an object`)
    }
    delete raw.$schema
    schemas[name] = raw
  }
  return schemas
}

function schemaRef(name: keyof typeof namedSchemas): { $ref: string } {
  return { $ref: `#/components/schemas/${name}` }
}

function jsonResponse(name: keyof typeof namedSchemas, status: "200" | "201") {
  return {
    [status]: {
      description: status === "201" ? "Created" : "OK",
      content: {
        "application/json": {
          schema: schemaRef(name),
        },
      },
    },
    default: {
      description: "Error",
      content: {
        "application/json": {
          schema: schemaRef("Error"),
        },
      },
    },
  }
}

const idempotencyHeader = {
  name: "Idempotency-Key",
  in: "header",
  required: false,
  schema: { type: "string", pattern: "^[A-Za-z0-9_-]{1,80}$" },
}

function pathParam(name: string, pattern: string) {
  return {
    name,
    in: "path",
    required: true,
    schema: { type: "string", pattern },
  }
}

function operation(input: {
  tag: "platform" | "marketplace" | "fleet"
  operationId: string
  summary: string
  bearer: boolean
  idempotency?: boolean
  parameters?: Record<string, unknown>[]
  body?: keyof typeof namedSchemas
  response: keyof typeof namedSchemas
  status?: "200" | "201"
}) {
  const parameters = [...(input.parameters ?? [])]
  if (input.idempotency) parameters.push(idempotencyHeader)
  return {
    tags: [input.tag],
    operationId: input.operationId,
    summary: input.summary,
    ...(input.bearer ? { security: [{ bearer: [] }] } : {}),
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(input.body
      ? {
          requestBody: {
            required: true,
            content: {
              "application/json": { schema: schemaRef(input.body) },
            },
          },
        }
      : {}),
    responses: jsonResponse(input.response, input.status ?? "200"),
  }
}

export function buildOpenApi(): Record<string, unknown> {
  return {
    openapi: "3.1.0",
    info: {
      title: "Slipworks",
      version: "0.1.0",
      description: "HTTP contracts for the Slipworks control plane, marketplace, and fleet.",
    },
    tags: [{ name: "platform" }, { name: "marketplace" }, { name: "fleet" }],
    paths: {
      "/health": {
        get: operation({
          tag: "platform",
          operationId: "getHealth",
          summary: "Liveness",
          bearer: false,
          response: "Health",
        }),
      },
      "/v1/catalog": {
        get: operation({
          tag: "platform",
          operationId: "getCatalog",
          summary: "Published catalog",
          bearer: false,
          response: "CatalogResponse",
        }),
      },
      "/v1/catalog/publish": {
        post: operation({
          tag: "platform",
          operationId: "publishCatalog",
          summary: "Run the catalog gates and publish the snapshot",
          bearer: true,
          idempotency: true,
          body: "PublishRequest",
          response: "PublishResponse",
        }),
      },
      "/v1/tenants": {
        post: operation({
          tag: "platform",
          operationId: "createTenant",
          summary: "Create a tenant and an owner token",
          bearer: false,
          idempotency: true,
          body: "CreateTenantRequest",
          response: "CreateTenantResponse",
          status: "201",
        }),
      },
      "/v1/tenants/{tenant_id}": {
        get: operation({
          tag: "platform",
          operationId: "getTenant",
          summary: "Read the caller tenant",
          bearer: true,
          parameters: [pathParam("tenant_id", "^tn_[0-9a-f]{32}$")],
          response: "TenantView",
        }),
      },
      "/v1/audit": {
        get: operation({
          tag: "platform",
          operationId: "listAudit",
          summary: "Audit records for the caller tenant",
          bearer: true,
          response: "AuditList",
        }),
      },
      "/v1/runtime/complete": {
        post: operation({
          tag: "platform",
          operationId: "completeRuntime",
          summary: "Send one Fireworks Nexus turn with model auto",
          bearer: true,
          idempotency: true,
          body: "RuntimeRequest",
          response: "RuntimeResponse",
        }),
      },
      "/v1/asks": {
        post: operation({
          tag: "marketplace",
          operationId: "createAsk",
          summary: "Record an ask",
          bearer: true,
          body: "CreateAskRequest",
          response: "Ask",
        }),
      },
      "/v1/quotes": {
        post: operation({
          tag: "marketplace",
          operationId: "createQuote",
          summary: "Quote the Stub from the published catalog",
          bearer: true,
          body: "CreateQuoteRequest",
          response: "Booking",
        }),
      },
      "/v1/holds": {
        post: operation({
          tag: "marketplace",
          operationId: "createHold",
          summary: "Hold a quote for at most 10 minutes",
          bearer: true,
          body: "CreateHoldRequest",
          response: "Booking",
        }),
      },
      "/v1/holds/{hold_id}/release": {
        post: operation({
          tag: "marketplace",
          operationId: "releaseHold",
          summary: "Release a hold",
          bearer: true,
          parameters: [pathParam("hold_id", "^hd_[0-9a-f]{32}$")],
          response: "Booking",
        }),
      },
      "/v1/payments": {
        post: operation({
          tag: "marketplace",
          operationId: "createPayment",
          summary: "Capture the quoted amount in Stripe test mode",
          bearer: true,
          idempotency: true,
          body: "CreatePaymentRequest",
          response: "Booking",
        }),
      },
      "/v1/bookings/{booking_id}": {
        get: operation({
          tag: "marketplace",
          operationId: "getBooking",
          summary: "Read a booking",
          bearer: true,
          parameters: [pathParam("booking_id", "^bk_[0-9a-f]{32}$")],
          response: "Booking",
        }),
      },
      "/v1/allocations": {
        post: operation({
          tag: "fleet",
          operationId: "createAllocation",
          summary: "Reserve a berth or start boot",
          bearer: true,
          idempotency: true,
          body: "CreateAllocationRequest",
          response: "Allocation",
        }),
      },
      "/v1/allocations/{allocation_id}/release": {
        post: operation({
          tag: "fleet",
          operationId: "releaseAllocation",
          summary: "Release an allocation",
          bearer: true,
          parameters: [pathParam("allocation_id", "^al_[0-9a-f]{32}$")],
          response: "Allocation",
        }),
      },
      "/v1/servers/{server_id}": {
        get: operation({
          tag: "fleet",
          operationId: "getServer",
          summary: "Read a server, including the join password for the owner",
          bearer: true,
          parameters: [pathParam("server_id", "^sv_[0-9a-f]{32}$")],
          response: "Server",
        }),
      },
      "/v1/servers/{server_id}/stop": {
        post: operation({
          tag: "fleet",
          operationId: "stopServer",
          summary: "Stop a server",
          bearer: true,
          parameters: [pathParam("server_id", "^sv_[0-9a-f]{32}$")],
          response: "Server",
        }),
      },
    },
    components: {
      securitySchemes: {
        bearer: { type: "http", scheme: "bearer" },
      },
      schemas: componentSchemas(),
    },
  }
}
