import type { Face } from "@slipworks/contracts"

export type FleetName = Face
export type PoolName = "A" | "B"

const ranges = {
  yard: { A: [30000, 30031], B: [30032, 30063] },
  stage: { A: [30100, 30131], B: [30132, 30163] },
} as const satisfies Record<FleetName, Record<PoolName, readonly [number, number]>>

export class NamespaceFull extends Error {
  constructor() {
    super("pool is full")
    this.name = "NamespaceFull"
  }
}

export function rangeFor(fleet: FleetName, pool: PoolName): readonly [number, number] {
  return ranges[fleet][pool]
}

export function portInNamespace(fleet: FleetName, pool: PoolName, port: number): boolean {
  const [start, end] = rangeFor(fleet, pool)
  return port >= start && port <= end
}

export function containerName(fleet: FleetName, pool: PoolName, port: number): string {
  return `slipworks-${fleet}-${pool.toLowerCase()}-${port}`
}

export function networkName(fleet: FleetName): string {
  return `slipworks-${fleet}`
}

function keyFor(fleet: FleetName, pool: PoolName): string {
  return `${fleet}:${pool}`
}

export class PortLedger {
  #used = new Map<string, Set<number>>()

  #set(fleet: FleetName, pool: PoolName): Set<number> {
    const key = keyFor(fleet, pool)
    const found = this.#used.get(key)
    if (found) return found
    const created = new Set<number>()
    this.#used.set(key, created)
    return created
  }

  claim(fleet: FleetName, pool: PoolName): number {
    const used = this.#set(fleet, pool)
    const [start, end] = rangeFor(fleet, pool)
    for (let port = start; port <= end; port += 1) {
      if (!used.has(port)) {
        used.add(port)
        return port
      }
    }
    throw new NamespaceFull()
  }

  hold(fleet: FleetName, pool: PoolName, port: number): void {
    if (!portInNamespace(fleet, pool, port)) {
      throw new Error("port is outside its fleet")
    }
    const used = this.#set(fleet, pool)
    if (used.has(port)) throw new Error("port is already claimed")
    used.add(port)
  }

  free(fleet: FleetName, pool: PoolName, port: number): void {
    this.#set(fleet, pool).delete(port)
  }
}
