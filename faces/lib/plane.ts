import { createHash, randomBytes } from "node:crypto"
import {
  allocationSchema,
  askSchema,
  bookingSchema,
  bootStepNames,
  bootStepsSchema,
  canTransition,
  createAllocationRequestSchema,
  createAskRequestSchema,
  createHoldRequestSchema,
  createPaymentRequestSchema,
  createQuoteRequestSchema,
  createTenantRequestSchema,
  holdSchema,
  mintAllocationId,
  mintAskId,
  mintAuditId,
  mintBookingId,
  mintHoldId,
  mintMemberId,
  mintPaymentId,
  mintQuoteId,
  mintRequestId,
  mintServerId,
  mintTenantId,
  mintToken,
  paymentSchema,
  quoteSchema,
  serverSchema,
  tenantViewSchema,
  tokenSchema,
  type Allocation,
  type Ask,
  type Booking,
  type BootStepName,
  type BootSteps,
  type CatalogSnapshot,
  type Payment,
  type RequestId,
  type Server,
  type Tenant,
} from "@slipworks/contracts"
import { quoteCents, sellableStub, yardSnapshot } from "./catalog.ts"
import { PlaneError } from "./errors.ts"
import { shortCode, toInstant } from "./format.ts"

type Member = { id: ReturnType<typeof mintMemberId>; tenant_id: Tenant["id"]; role: "owner"; label: string }
type Session = { tokenHash: string; tenant: Tenant; member: Member }

type Meta = {
  code: string
  title: string
  email: string | null
  idleMinutes: number
  allocationId: string | null
  serverId: string | null
}

type Boot = {
  bookingId: Booking["id"]
  tenantId: Tenant["id"]
  holdId: string
  paymentId: string
  catalogId: string
  pool: "A" | "B"
  berth: string
  playersMax: number
  idleMinutes: number
  endsAt: string
  startedAt: number
  failAt: BootStepName | null
  stopped: boolean
  password: string | null
  code: string
  title: string
  serverId: Server["id"]
}

export type ServerView = {
  server: Server
  started_at: string
  title: string
  code: string
  logs: { stamp: string; line: string }[]
  ask_to_joinable_ms: number | null
}

export type FacesAudit = {
  id: string
  at: string
  tenant_id: string
  action: string
  subject_id: string
  request_id: string
  summary: string
}

type Replay = { hash: string; status: number; body: unknown }

const STEP_LINES: Record<BootStepName, (boot: Boot) => string> = {
  reserve_berth: (boot) => `berth reserved  pool=${boot.pool} berth=${boot.berth}`,
  pull_image: () => "image ready  stub:1.4",
  write_world: (boot) => `config written  slots=${boot.playersMax} pw=set`,
  start_process: () => "process start",
  health_check: () => "health check  tick steady",
  open_join: () => "join address open",
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

function instant(date: Date): string {
  return toInstant(date)
}

function requireToken(token: string | null): string {
  if (!token || !tokenSchema.safeParse(token).success) {
    throw new PlaneError(401, "unauthorized", "bearer token is required")
  }
  return token
}

function stepsFor(index: number, mode: "boot" | "fail" | "done", stepMs: number): BootSteps {
  const built = bootStepNames.map((name, stepIndex) => {
    let state: "done" | "active" | "waiting" | "failed" = "waiting"
    if (mode === "done" || stepIndex < index) state = "done"
    else if (stepIndex === index) state = mode === "fail" ? "failed" : "active"
    return { name, state, duration_ms: state === "done" ? stepMs : null }
  })
  return bootStepsSchema.parse(built)
}

function stamp(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  const tenth = Math.floor((Math.max(0, ms) % 1000) / 100)
  return `T+${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${tenth}`
}

export function createPlane(options?: {
  now?: () => Date
  stepMs?: number
  snapshot?: CatalogSnapshot
}) {
  const now = options?.now ?? (() => new Date())
  const stepMs = options?.stepMs ?? 700
  let snapshot = options?.snapshot ?? yardSnapshot
  const sessions = new Map<string, Session>()
  const asks = new Map<string, Ask>()
  const bookings = new Map<string, Booking>()
  const metas = new Map<string, Meta>()
  const allocations = new Map<string, Allocation>()
  const boots = new Map<string, Boot>()
  const audits: FacesAudit[] = []
  const replays = new Map<string, Replay>()

  function sessionOf(token: string | null): Session {
    const raw = requireToken(token)
    const found = sessions.get(sha256(raw))
    if (!found) throw new PlaneError(401, "unauthorized", "bearer token is required")
    return found
  }

  function audit(tenantId: string, action: string, subjectId: string, requestId: RequestId, summary: string): void {
    audits.push({
      id: mintAuditId(),
      at: instant(now()),
      tenant_id: tenantId,
      action,
      subject_id: subjectId,
      request_id: requestId,
      summary,
    })
  }

  function replay(scope: string, key: string | null, body: unknown): Replay | null {
    if (!key) return null
    const hash = sha256(JSON.stringify(body))
    const found = replays.get(`${scope} ${key}`)
    if (!found) return null
    if (found.hash !== hash) throw new PlaneError(409, "conflict", "idempotency key was used with a different body")
    return found
  }

  function remember(scope: string, key: string | null, body: unknown, status: number, response: unknown): void {
    if (!key) return
    replays.set(`${scope} ${key}`, { hash: sha256(JSON.stringify(body)), status, body: response })
  }

  function ownBooking(token: string | null, id: string): { session: Session; booking: Booking; meta: Meta } {
    const session = sessionOf(token)
    const booking = bookings.get(id)
    const meta = booking ? metas.get(id) : undefined
    if (!booking || !meta || booking.tenant_id !== session.tenant.id) {
      throw new PlaneError(404, "not_found", "booking not found")
    }
    return { session, booking, meta }
  }

  function project(boot: Boot): Server {
    const elapsed = Math.max(0, now().getTime() - boot.startedAt)
    const reached = Math.floor(elapsed / stepMs)
    const failIndex = boot.failAt ? bootStepNames.indexOf(boot.failAt) : -1
    let phase: Server["phase"] = "booting"
    let steps: BootSteps
    if (boot.stopped) {
      phase = "stopped"
      steps = stepsFor(0, "done", stepMs)
    } else if (failIndex >= 0) {
      phase = "failed"
      steps = stepsFor(failIndex, "fail", stepMs)
    } else if (reached >= bootStepNames.length) {
      phase = "joinable"
      steps = stepsFor(0, "done", stepMs)
      if (!boot.password) boot.password = `pw-${randomBytes(6).toString("hex")}`
    } else {
      steps = stepsFor(reached, "boot", stepMs)
    }

    const base = {
      id: boot.serverId,
      tenant_id: boot.tenantId,
      hold_id: boot.holdId,
      payment_id: boot.paymentId,
      catalog_entry_id: boot.catalogId,
      pool: boot.pool,
      berth: boot.berth,
      players_online: 0,
      players_max: boot.playersMax,
      idle_stop_minutes: boot.idleMinutes,
      ends_at: boot.endsAt,
      steps,
    }
    const server = serverSchema.parse(
      phase === "joinable"
        ? {
            ...base,
            phase,
            join_address: "join.example:30000",
            password: boot.password,
            invite_path: `/j/${boot.code}`,
            failure: null,
          }
        : phase === "failed"
          ? {
              ...base,
              phase,
              join_address: null,
              password: null,
              invite_path: null,
              failure: { step: boot.failAt, message: "Boot failed." },
            }
          : phase === "stopped"
            ? {
                ...base,
                phase,
                join_address: "join.example:30000",
                password: null,
                invite_path: `/j/${boot.code}`,
                failure: null,
              }
            : { ...base, phase: "booting", join_address: null, password: null, invite_path: null, failure: null },
    )
    syncBooking(boot, server)
    return server
  }

  function syncBooking(boot: Boot, server: Server): void {
    const booking = bookings.get(boot.bookingId)
    if (!booking || (booking.status !== "booting" && booking.status !== "boot_failed" && booking.status !== "joinable")) {
      return
    }
    const payment = "payment" in booking ? booking.payment : null
    if (!payment) return
    if (server.phase === "joinable" && booking.status === "booting") {
      if (!canTransition("booting", "joinable")) return
      bookings.set(
        boot.bookingId,
        bookingSchema.parse({
          status: "joinable",
          id: booking.id,
          tenant_id: booking.tenant_id,
          payment,
          server_id: server.id,
        }),
      )
    } else if (server.phase === "failed" && booking.status === "booting") {
      if (!canTransition("booting", "boot_failed")) return
      bookings.set(
        boot.bookingId,
        bookingSchema.parse({
          status: "boot_failed",
          id: booking.id,
          tenant_id: booking.tenant_id,
          payment,
          server_id: server.id,
        }),
      )
    }
  }

  function expireHold(booking: Booking, requestId: RequestId): Booking {
    if (booking.status !== "held") return booking
    if (now().getTime() <= Date.parse(booking.hold.expires_at)) return booking
    const next = bookingSchema.parse({
      status: "expired",
      id: booking.id,
      tenant_id: booking.tenant_id,
      quote: booking.quote,
      hold: { ...booking.hold, status: "expired" },
    })
    bookings.set(booking.id, next)
    const meta = metas.get(booking.id)
    if (meta?.allocationId) {
      const allocation = allocations.get(meta.allocationId)
      if (allocation && allocation.state === "reserved") {
        allocations.set(
          allocation.id,
          allocationSchema.parse({ ...allocation, intent: allocation.intent, state: "released", server_id: null }),
        )
      }
    }
    audit(booking.tenant_id, "hold.expire", booking.hold.id, requestId, "hold expired")
    return next
  }

  function logsFor(boot: Boot, server: Server): { stamp: string; line: string }[] {
    const lines: { stamp: string; line: string }[] = []
    server.steps.forEach((step, index) => {
      if (step.state === "waiting") return
      const line = STEP_LINES[step.name](boot)
      lines.push({ stamp: stamp(index * stepMs + (step.state === "done" ? stepMs : Math.floor(stepMs / 2))), line })
    })
    return lines.slice(-5)
  }

  function viewOf(boot: Boot, server: Server): ServerView {
    return {
      server,
      started_at: new Date(boot.startedAt).toISOString(),
      title: boot.title,
      code: boot.code,
      logs: logsFor(boot, server),
      ask_to_joinable_ms: server.phase === "joinable" ? Math.max(stepMs * bootStepNames.length, now().getTime() - boot.startedAt) : null,
    }
  }

  return {
    catalog(): CatalogSnapshot {
      return snapshot
    },
    publish(next: CatalogSnapshot): void {
      snapshot = next
    },
    createTenant(
      body: unknown,
      requestId: RequestId,
      idempotencyKey: string | null = null,
    ): { tenant: Tenant; member: Member; token: string } {
      const parsed = createTenantRequestSchema.safeParse(body)
      if (!parsed.success) throw new PlaneError(400, "invalid", "tenant body is invalid")
      const hit = replay("tenant", idempotencyKey, body)
      if (hit) return hit.body as { tenant: Tenant; member: Member; token: string }
      const tenant = {
        id: mintTenantId(),
        kind: parsed.data.kind,
        name: parsed.data.name,
        created_at: instant(now()),
      }
      const member: Member = {
        id: mintMemberId(),
        tenant_id: tenant.id,
        role: "owner",
        label: parsed.data.owner_label,
      }
      const token = mintToken()
      sessions.set(sha256(token), { tokenHash: sha256(token), tenant, member })
      const created = { tenant, member, token }
      remember("tenant", idempotencyKey, body, 201, created)
      audit(tenant.id, "tenant.create", tenant.id, requestId, `created ${tenant.kind} tenant`)
      return created
    },
    ensurePlayer(token: string | null, requestId: RequestId): { tenant: Tenant; member: Member; token: string; created: boolean } {
      if (token && tokenSchema.safeParse(token).success) {
        const found = sessions.get(sha256(token))
        if (found) return { tenant: found.tenant, member: found.member, token, created: false }
      }
      const created = this.createTenant({ kind: "player", name: "You", owner_label: "You" }, requestId)
      return { ...created, created: true }
    },
    readTenant(token: string | null, tenantId: string) {
      const session = sessionOf(token)
      if (session.tenant.id !== tenantId) throw new PlaneError(404, "not_found", "tenant not found")
      return tenantViewSchema.parse({ tenant: session.tenant, members: [session.member] })
    },
    who(token: string | null): { tenantId: Tenant["id"] } {
      return { tenantId: sessionOf(token).tenant.id }
    },
    createAsk(token: string | null, body: unknown, requestId: RequestId): Ask {
      const session = sessionOf(token)
      const parsed = createAskRequestSchema.safeParse(body)
      if (!parsed.success) throw new PlaneError(400, "invalid", "ask body is invalid")
      const ask = askSchema.parse({
        id: mintAskId(),
        tenant_id: session.tenant.id,
        text: parsed.data.text,
        input_mode: parsed.data.input_mode,
        submitted_at: instant(now()),
      })
      asks.set(ask.id, ask)
      audit(session.tenant.id, "ask.create", ask.id, requestId, "ask received")
      return ask
    },
    createQuote(token: string | null, body: unknown, requestId: RequestId, code?: string): Booking {
      const session = sessionOf(token)
      const parsed = createQuoteRequestSchema.safeParse(body)
      if (!parsed.success) throw new PlaneError(400, "invalid", "quote body is invalid")
      const ask = asks.get(parsed.data.ask_id)
      if (!ask || ask.tenant_id !== session.tenant.id) throw new PlaneError(404, "not_found", "ask not found")
      const stub = sellableStub(snapshot)
      if (!stub) throw new PlaneError(409, "catalog_not_sellable", "Stub is not sellable")
      if (parsed.data.players < stub.players_min || parsed.data.players > stub.players_max) {
        throw new PlaneError(400, "invalid", "player count is outside the Stub limit")
      }
      const windowMs = Date.parse(parsed.data.end_at) - Date.parse(parsed.data.start_at)
      const hours = windowMs / 3_600_000
      if (hours < 1 || hours > 24) throw new PlaneError(400, "invalid", "the window must be 1 to 24 hours")
      const createdAt = instant(now())
      const quote = quoteSchema.parse({
        id: mintQuoteId(),
        ask_id: ask.id,
        tenant_id: session.tenant.id,
        catalog_entry_id: stub.id,
        slug: "stub",
        players: parsed.data.players,
        start_at: parsed.data.start_at,
        end_at: parsed.data.end_at,
        price_cents: quoteCents(stub.price_cents, hours),
        currency: "USD",
        valid_until: instant(new Date(now().getTime() + 15 * 60 * 1000)),
        created_at: createdAt,
      })
      const booking = bookingSchema.parse({
        status: "quoted",
        id: mintBookingId(),
        tenant_id: session.tenant.id,
        ask,
        quote,
      })
      const title = quoteLabelTitle(parsed.data.players, parsed.data.start_at, ask.text, now())
      bookings.set(booking.id, booking)
      metas.set(booking.id, {
        code: code && /^[A-Z2-9]{4}$/.test(code) ? code : shortCode(booking.id),
        title,
        email: null,
        idleMinutes: 30,
        allocationId: null,
        serverId: null,
      })
      audit(session.tenant.id, "quote.create", booking.id, requestId, `quoted ${quote.price_cents} cents`)
      return booking
    },
    createHold(token: string | null, body: unknown, requestId: RequestId, idempotencyKey: string | null): { status: number; body: Booking } {
      const session = sessionOf(token)
      const parsed = createHoldRequestSchema.safeParse(body)
      if (!parsed.success) throw new PlaneError(400, "invalid", "hold body is invalid")
      const hit = replay(`hold ${session.tenant.id}`, idempotencyKey, body)
      if (hit) return { status: hit.status, body: hit.body as Booking }
      const found = [...bookings.values()].find(
        (item) => item.status === "quoted" && item.quote.id === parsed.data.quote_id && item.tenant_id === session.tenant.id,
      )
      if (!found || found.status !== "quoted") throw new PlaneError(404, "not_found", "quote not found")
      if (now().getTime() > Date.parse(found.quote.valid_until)) {
        throw new PlaneError(409, "conflict", "the quote expired")
      }
      const meta = metas.get(found.id)
      if (!meta) throw new PlaneError(404, "not_found", "quote not found")
      const stub = sellableStub(snapshot)
      if (!stub) throw new PlaneError(409, "catalog_not_sellable", "Stub is not sellable")
      const placed = instant(now())
      const hold = holdSchema.parse({
        id: mintHoldId(),
        quote_id: found.quote.id,
        tenant_id: session.tenant.id,
        placed_at: placed,
        expires_at: instant(new Date(now().getTime() + 10 * 60 * 1000)),
        status: "active",
      })
      const allocation = allocationSchema.parse({
        id: mintAllocationId(),
        tenant_id: session.tenant.id,
        catalog_entry_id: stub.id,
        hold_id: hold.id,
        pool: "A",
        intent: "reserve",
        state: "reserved",
        server_id: null,
      })
      const booking = bookingSchema.parse({
        status: "held",
        id: found.id,
        tenant_id: session.tenant.id,
        ask: found.ask,
        quote: found.quote,
        hold,
      })
      if (!canTransition("quoted", "held")) throw new PlaneError(409, "conflict", "booking cannot be held")
      allocations.set(allocation.id, allocation)
      bookings.set(booking.id, booking)
      metas.set(booking.id, { ...meta, allocationId: allocation.id })
      audit(session.tenant.id, "hold.place", hold.id, requestId, "hold placed for 10 minutes")
      audit(session.tenant.id, "allocation.reserve", allocation.id, requestId, "berth reserved in pool A")
      const response = { status: 200, body: booking }
      remember(`hold ${session.tenant.id}`, idempotencyKey, body, 200, booking)
      return response
    },
    allocate(
      token: string | null,
      body: unknown,
      requestId: RequestId,
      idempotencyKey: string | null,
    ): { status: number; body: Allocation } {
      const session = sessionOf(token)
      const parsed = createAllocationRequestSchema.safeParse(body)
      if (!parsed.success) throw new PlaneError(400, "invalid", "allocation body is invalid")
      const hit = replay(`alloc ${session.tenant.id}`, idempotencyKey, body)
      if (hit) return { status: hit.status, body: hit.body as Allocation }
      const found = [...bookings.values()].find(
        (item) => item.status === "held" && item.hold.id === parsed.data.hold_id && item.tenant_id === session.tenant.id,
      )
      if (!found || found.status !== "held") throw new PlaneError(404, "not_found", "hold not found")
      const meta = metas.get(found.id)
      const existing = meta?.allocationId ? allocations.get(meta.allocationId) : undefined
      if (parsed.data.intent !== "reserve" || !existing || existing.state !== "reserved") {
        throw new PlaneError(409, "conflict", "boot starts when the payment is captured")
      }
      if (parsed.data.catalog_entry_id !== existing.catalog_entry_id || parsed.data.pool !== existing.pool) {
        throw new PlaneError(409, "conflict", "allocation does not match the hold")
      }
      const response = { status: 200, body: existing }
      remember(`alloc ${session.tenant.id}`, idempotencyKey, body, 200, existing)
      return response
    },
    releaseHold(token: string | null, holdId: string, requestId: RequestId): Booking {
      const session = sessionOf(token)
      const found = [...bookings.values()].find(
        (item) => item.status === "held" && item.hold.id === holdId && item.tenant_id === session.tenant.id,
      )
      if (!found || found.status !== "held") throw new PlaneError(404, "not_found", "hold not found")
      const current = expireHold(found, requestId)
      if (current.status !== "held") throw new PlaneError(409, "hold_expired", "the hold expired")
      const booking = bookingSchema.parse({
        status: "released",
        id: current.id,
        tenant_id: current.tenant_id,
        quote: current.quote,
        hold: { ...current.hold, status: "released" },
      })
      bookings.set(booking.id, booking)
      const meta = metas.get(booking.id)
      if (meta?.allocationId) {
        const allocation = allocations.get(meta.allocationId)
        if (allocation) {
          allocations.set(
            allocation.id,
            allocationSchema.parse({
              id: allocation.id,
              tenant_id: allocation.tenant_id,
              catalog_entry_id: allocation.catalog_entry_id,
              hold_id: allocation.hold_id,
              pool: allocation.pool,
              intent: "reserve",
              state: "released",
              server_id: null,
            }),
          )
        }
      }
      audit(session.tenant.id, "hold.release", holdId, requestId, "hold released")
      return booking
    },
    pay(
      token: string | null,
      body: unknown,
      requestId: RequestId,
      idempotencyKey: string | null,
      outcome: "capture" | "decline",
      idleMinutes: number,
    ): { status: number; body: unknown } {
      const session = sessionOf(token)
      if (!idempotencyKey) throw new PlaneError(400, "invalid", "idempotency key is required")
      const parsed = createPaymentRequestSchema.safeParse(body)
      if (!parsed.success) throw new PlaneError(400, "invalid", "payment body is invalid")
      if (idleMinutes !== 30 && idleMinutes !== 180) throw new PlaneError(400, "invalid", "idle stop is invalid")
      const replayBody = { ...parsed.data, outcome, idleMinutes }
      const hit = replay(`pay ${session.tenant.id}`, idempotencyKey, replayBody)
      if (hit) {
        if (hit.status === 402) {
          throw new PlaneError(402, "payment_declined", "Card was declined. Your hold is still active.")
        }
        return { status: hit.status, body: hit.body }
      }
      const found = [...bookings.values()].find(
        (item) => item.status === "held" && item.hold.id === parsed.data.hold_id && item.tenant_id === session.tenant.id,
      )
      if (!found || found.status !== "held") throw new PlaneError(404, "not_found", "hold not found")
      const current = expireHold(found, requestId)
      if (current.status !== "held") throw new PlaneError(409, "hold_expired", "the hold expired")
      const payment = paymentSchema.parse({
        id: mintPaymentId(),
        hold_id: current.hold.id,
        tenant_id: session.tenant.id,
        provider: "stripe_test",
        provider_ref: outcome === "decline" ? null : `pi_${randomBytes(8).toString("hex")}`,
        amount_cents: current.quote.price_cents,
        currency: "USD",
        status: outcome === "decline" ? "declined" : "captured",
        idempotency_key: idempotencyKey,
      })
      if (outcome === "decline") {
        audit(session.tenant.id, "payment.decline", payment.id, requestId, "payment declined")
        const error = { code: "payment_declined" as const, payment }
        remember(`pay ${session.tenant.id}`, idempotencyKey, replayBody, 402, error)
        throw new PlaneError(402, "payment_declined", "Card was declined. Your hold is still active.")
      }
      const stub = sellableStub(snapshot)
      if (!stub) throw new PlaneError(409, "catalog_not_sellable", "Stub is not sellable")
      const meta = metas.get(current.id)
      if (!meta) throw new PlaneError(404, "not_found", "hold not found")
      const serverId = mintServerId()
      const boot: Boot = {
        bookingId: current.id,
        tenantId: session.tenant.id,
        holdId: current.hold.id,
        paymentId: payment.id,
        catalogId: stub.id,
        pool: "A",
        berth: stub.berth,
        playersMax: current.quote.players,
        idleMinutes,
        endsAt: current.quote.end_at,
        startedAt: now().getTime(),
        failAt: null,
        stopped: false,
        password: null,
        code: meta.code,
        title: meta.title,
        serverId,
      }
      const allocation = allocationSchema.parse({
        id: meta.allocationId ?? mintAllocationId(),
        tenant_id: session.tenant.id,
        catalog_entry_id: stub.id,
        hold_id: current.hold.id,
        pool: "A",
        intent: "boot",
        state: "booting",
        server_id: serverId,
      })
      const booking = bookingSchema.parse({
        status: "booting",
        id: current.id,
        tenant_id: session.tenant.id,
        payment,
        server_id: serverId,
      })
      if (!canTransition("held", "captured") || !canTransition("captured", "booting")) {
        throw new PlaneError(409, "conflict", "booking cannot boot")
      }
      allocations.set(allocation.id, allocation)
      boots.set(serverId, boot)
      bookings.set(booking.id, booking)
      metas.set(booking.id, { ...meta, idleMinutes, serverId, allocationId: allocation.id, email: meta.email })
      audit(session.tenant.id, "payment.capture", payment.id, requestId, `captured ${payment.amount_cents} cents`)
      audit(session.tenant.id, "allocation.boot", allocation.id, requestId, "boot started")
      const response = { status: 200, body: booking }
      remember(`pay ${session.tenant.id}`, idempotencyKey, replayBody, 200, booking)
      return response
    },
    bookingForHold(token: string | null, holdId: string): Booking {
      const session = sessionOf(token)
      const found = [...bookings.values()].find(
        (item) => "hold" in item && item.hold.id === holdId && item.tenant_id === session.tenant.id,
      )
      if (!found) throw new PlaneError(404, "not_found", "hold not found")
      return found
    },
    getBooking(token: string | null, id: string, requestId: RequestId): Booking {
      const { booking, meta } = ownBooking(token, id)
      if (booking.status === "held") return expireHold(booking, requestId)
      if (meta.serverId) {
        const boot = boots.get(meta.serverId)
        if (boot) project(boot)
      }
      const fresh = bookings.get(id)
      if (!fresh) throw new PlaneError(404, "not_found", "booking not found")
      return fresh
    },
    getServer(token: string | null, id: string): Server {
      const session = sessionOf(token)
      const boot = boots.get(id as Server["id"])
      if (!boot || boot.tenantId !== session.tenant.id) throw new PlaneError(404, "not_found", "server not found")
      return project(boot)
    },
    serverView(token: string | null, id: string): ServerView {
      const session = sessionOf(token)
      const boot = boots.get(id as Server["id"])
      if (!boot || boot.tenantId !== session.tenant.id) throw new PlaneError(404, "not_found", "server not found")
      return viewOf(boot, project(boot))
    },
    listServers(token: string | null): ServerView[] {
      const session = sessionOf(token)
      return [...boots.values()]
        .filter((boot) => boot.tenantId === session.tenant.id)
        .map((boot) => viewOf(boot, project(boot)))
    },
    stopServer(token: string | null, id: string, requestId: RequestId): Server {
      const session = sessionOf(token)
      const boot = boots.get(id as Server["id"])
      if (!boot || boot.tenantId !== session.tenant.id) throw new PlaneError(404, "not_found", "server not found")
      const current = project(boot)
      if (current.phase !== "joinable") throw new PlaneError(409, "conflict", "only a running server can be stopped")
      boot.stopped = true
      const server = project(boot)
      const booking = bookings.get(boot.bookingId)
      if (booking && booking.status === "joinable" && canTransition("joinable", "stopped")) {
        bookings.set(
          booking.id,
          bookingSchema.parse({
            status: "stopped",
            id: booking.id,
            tenant_id: booking.tenant_id,
            server_id: server.id,
          }),
        )
      }
      audit(session.tenant.id, "server.stop", server.id, requestId, "server stopped")
      return server
    },
    extendServer(token: string | null, id: string, requestId: RequestId): Server {
      const session = sessionOf(token)
      const boot = boots.get(id as Server["id"])
      if (!boot || boot.tenantId !== session.tenant.id) throw new PlaneError(404, "not_found", "server not found")
      const current = project(boot)
      if (current.phase !== "joinable") throw new PlaneError(409, "conflict", "only a running server can be extended")
      boot.endsAt = instant(new Date(Date.parse(boot.endsAt) + 3_600_000))
      audit(session.tenant.id, "server.extend", boot.serverId, requestId, "added 1 hour")
      return project(boot)
    },
    failServer(token: string | null, id: string, step: BootStepName): Server {
      const session = sessionOf(token)
      const boot = boots.get(id as Server["id"])
      if (!boot || boot.tenantId !== session.tenant.id) throw new PlaneError(404, "not_found", "server not found")
      boot.failAt = step
      boot.stopped = false
      audit(session.tenant.id, "server.fail", boot.serverId, mintRequestId(), `boot failed at ${step}`)
      return project(boot)
    },
    retryServer(token: string | null, id: string, requestId: RequestId): Server {
      const session = sessionOf(token)
      const boot = boots.get(id as Server["id"])
      if (!boot || boot.tenantId !== session.tenant.id) throw new PlaneError(404, "not_found", "server not found")
      const current = project(boot)
      if (current.phase !== "failed") throw new PlaneError(409, "conflict", "only a failed boot can be retried")
      const booking = bookings.get(boot.bookingId)
      if (!booking || booking.status !== "boot_failed" || !("payment" in booking)) {
        throw new PlaneError(409, "conflict", "only a failed boot can be retried")
      }
      if (!canTransition("boot_failed", "booting")) throw new PlaneError(409, "conflict", "only a failed boot can be retried")
      boot.failAt = null
      boot.stopped = false
      boot.password = null
      boot.startedAt = now().getTime()
      bookings.set(
        booking.id,
        bookingSchema.parse({
          status: "booting",
          id: booking.id,
          tenant_id: booking.tenant_id,
          payment: booking.payment,
          server_id: boot.serverId,
        }),
      )
      audit(session.tenant.id, "server.retry", boot.serverId, requestId, "boot retried")
      return project(boot)
    },
    setReceipt(token: string | null, bookingId: string, email: string): void {
      const { meta } = ownBooking(token, bookingId)
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 80) {
        throw new PlaneError(400, "invalid", "email is invalid")
      }
      metas.set(bookingId, { ...meta, email })
    },
    meta(token: string | null, bookingId: string): Meta {
      return ownBooking(token, bookingId).meta
    },
    noteRuntime(token: string | null, requestId: RequestId, idempotencyKey: string | null): void {
      const session = sessionOf(token)
      if (!idempotencyKey) throw new PlaneError(400, "invalid", "idempotency key is required")
      const hit = replay(`runtime ${session.tenant.id}`, idempotencyKey, {})
      if (hit) return
      audit(session.tenant.id, "runtime.complete", session.tenant.id, requestId, "runtime complete")
      remember(`runtime ${session.tenant.id}`, idempotencyKey, {}, 200, { ok: true })
    },
    auditFor(token: string | null): FacesAudit[] {
      const session = sessionOf(token)
      return audits.filter((record) => record.tenant_id === session.tenant.id)
    },
    paymentOf(booking: Booking): Payment | null {
      return "payment" in booking ? booking.payment : null
    },
  }
}

function quoteLabelTitle(players: number, startAt: string, text: string, now: Date): string {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", hourCycle: "h23" }).format(
      new Date(startAt),
    ),
  )
  if (hour >= 17) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(startAt))
    const nowParts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      month: "2-digit",
      day: "2-digit",
    }).format(now)
    const tomorrow = new Date(now.getTime() + 24 * 3_600_000)
    const tomorrowParts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      month: "2-digit",
      day: "2-digit",
    }).format(tomorrow)
    if (parts === nowParts || parts === tomorrowParts) return `Crew ${players}, tonight`
  }
  const trimmed = text.trim().replace(/\s+/g, " ")
  return trimmed.slice(0, 40)
}

export type Plane = ReturnType<typeof createPlane>
