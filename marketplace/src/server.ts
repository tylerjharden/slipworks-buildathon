import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import {
  errorSchema,
  healthSchema,
  idempotencyKeySchema,
  mintRequestId,
  tokenSchema,
  type ErrorCode,
  type RequestId,
} from "@slipworks/contracts"
import {
  applyWebhook,
  CheckoutError,
  createAsk,
  createHold,
  createPayment,
  createQuote,
  createTrial,
  getBooking,
  releaseHold,
  type Trail,
} from "./checkout.ts"
import { PortError, type CatalogPort, type FleetPort, type NexusPort, type SessionPort, type StripePort } from "./ports.ts"
import { FileStore, sha256, type MarketState } from "./store.ts"
import { readWebhook } from "./stripe.ts"

const BODY_LIMIT = 1_000_000

export type MarketplaceDeps = {
  now: () => string
  sessions: SessionPort
  catalog: CatalogPort
  nexus: NexusPort
  fleet: FleetPort
  stripe: StripePort
  webhookSecret: string
  paymentMethod: string
  stripeReady?: boolean
  nexusMode?: "fireworks" | "yard"
}

function sendJson(res: ServerResponse, status: number, body: unknown, requestId: RequestId): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "x-request-id": requestId,
  })
  res.end(payload)
}

function errorBody(status: number, code: ErrorCode, message: string, requestId: RequestId): { status: number; body: unknown } {
  return {
    status,
    body: errorSchema.parse({ error: { code, message, request_id: requestId } }),
  }
}

async function readRaw(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > BODY_LIMIT) throw new CheckoutError(400, "invalid", "body is too large")
    chunks.push(buf)
  }
  if (size === 0) throw new CheckoutError(400, "invalid", "body is required")
  return Buffer.concat(chunks).toString("utf8")
}

function readJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown
  } catch {
    throw new CheckoutError(400, "invalid", "body is not JSON")
  }
}

function idempotencyKey(req: IncomingMessage): string | null {
  const value = req.headers["idempotency-key"]
  if (value === undefined) return null
  if (Array.isArray(value) || !idempotencyKeySchema.safeParse(value).success) {
    throw new CheckoutError(400, "invalid", "idempotency key is invalid")
  }
  return value
}

function bearer(req: IncomingMessage): string {
  const header = req.headers.authorization
  if (typeof header !== "string" || !header.startsWith("Bearer ")) {
    throw new CheckoutError(401, "unauthorized", "bearer token is required")
  }
  const token = header.slice("Bearer ".length)
  if (!tokenSchema.safeParse(token).success) {
    throw new CheckoutError(401, "unauthorized", "bearer token is required")
  }
  return token
}

function writeTrail(store: FileStore, trail: Trail): void {
  for (const audit of trail.audits) store.appendAudit(audit)
  for (const event of trail.events) store.appendEvent(event)
}

export async function startMarketplace(options: {
  dataDir: string
  port: number
  deps: MarketplaceDeps
}): Promise<{ url: string; close(): Promise<void> }> {
  const store = new FileStore(options.dataDir)
  let tail = Promise.resolve()
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn)
    tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  const server = createServer((req, res) => {
    void exclusive(async () => {
      const requestId = mintRequestId()
      const trail: Trail = { audits: [], events: [] }
      let state: MarketState | null = null
      try {
        const url = new URL(req.url ?? "/", "http://127.0.0.1")
        if (req.method === "GET" && url.pathname === "/health") {
          sendJson(res, 200, healthSchema.parse({ ok: true }), requestId)
          return
        }
        if (req.method === "GET" && url.pathname === "/v1/readiness") {
          sendJson(
            res,
            200,
            {
              stripe_test: options.deps.stripeReady === true,
              nexus: options.deps.nexusMode === "yard" ? "yard" : "fireworks",
            },
            requestId,
          )
          return
        }

        state = store.load()
        const loaded = state
        const checkout = {
          now: options.deps.now,
          catalog: options.deps.catalog,
          nexus: options.deps.nexus,
          fleet: options.deps.fleet,
          stripe: options.deps.stripe,
          paymentMethod: options.deps.paymentMethod,
          persist: () => store.save(loaded),
        }

        if (req.method === "POST" && url.pathname === "/v1/stripe/webhook") {
          const raw = await readRaw(req)
          const signature = req.headers["stripe-signature"]
          const notice = readWebhook(raw, Array.isArray(signature) ? undefined : signature, options.deps.webhookSecret)
          if (!notice) throw new CheckoutError(400, "invalid", "signature is invalid")
          const result = applyWebhook(loaded, checkout, notice, requestId, trail)
          store.save(loaded)
          writeTrail(store, trail)
          sendJson(res, result.status, result.body, requestId)
          return
        }

        const token = bearer(req)
        let session
        try {
          session = await options.deps.sessions.authenticate(token)
        } catch (error) {
          if (error instanceof PortError) throw new CheckoutError(500, "invalid", "marketplace failed")
          throw error
        }
        if (!session) throw new CheckoutError(401, "unauthorized", "bearer token is required")
        const caller = { ...session, token, requestId }

        const holdRelease = /^\/v1\/holds\/([^/]+)\/release$/.exec(url.pathname)
        const holdId = holdRelease?.[1]
        const bookingMatch = /^\/v1\/bookings\/([^/]+)$/.exec(url.pathname)
        const bookingId = bookingMatch?.[1]
        let result: { status: number; body: unknown }

        if (req.method === "POST" && url.pathname === "/v1/asks") {
          result = createAsk(loaded, checkout, caller, readJson(await readRaw(req)), trail)
        } else if (req.method === "POST" && url.pathname === "/v1/quotes") {
          result = await createQuote(loaded, checkout, caller, readJson(await readRaw(req)), trail)
        } else if (req.method === "POST" && url.pathname === "/v1/holds") {
          result = await createHold(loaded, checkout, caller, readJson(await readRaw(req)), trail)
        } else if (req.method === "POST" && holdId) {
          result = await releaseHold(loaded, checkout, caller, decodeURIComponent(holdId), trail)
        } else if (req.method === "POST" && url.pathname === "/v1/payments") {
          const raw = await readRaw(req)
          result = await createPayment(loaded, checkout, caller, readJson(raw), idempotencyKey(req), sha256(raw), trail)
        } else if (req.method === "POST" && url.pathname === "/v1/trials") {
          const raw = await readRaw(req)
          result = await createTrial(loaded, checkout, caller, readJson(raw), idempotencyKey(req), sha256(raw), trail)
        } else if (req.method === "GET" && bookingId) {
          result = getBooking(loaded, checkout, caller, decodeURIComponent(bookingId), trail)
        } else {
          throw new CheckoutError(404, "not_found", "route not found")
        }

        store.save(loaded)
        writeTrail(store, trail)
        sendJson(res, result.status, result.body, requestId)
      } catch (error) {
        if (res.headersSent) return
        if (state && (trail.audits.length > 0 || trail.events.length > 0)) {
          try {
            store.save(state)
            writeTrail(store, trail)
          } catch (writeError) {
            const name = writeError instanceof Error ? writeError.name : "Error"
            process.stderr.write(`${JSON.stringify({ level: "error", request_id: requestId, name })}\n`)
          }
        }
        if (error instanceof CheckoutError) {
          const body = errorBody(error.status, error.code, error.message, requestId)
          sendJson(res, body.status, body.body, requestId)
          return
        }
        const name = error instanceof Error ? error.name : "Error"
        process.stderr.write(`${JSON.stringify({ level: "error", request_id: requestId, name })}\n`)
        const body = errorBody(500, "invalid", "marketplace failed", requestId)
        sendJson(res, body.status, body.body, requestId)
      }
    })
  })

  await new Promise<void>((resolve) => {
    server.listen(options.port, "127.0.0.1", () => resolve())
  })
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("marketplace did not bind a port")

  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      }),
  }
}
