import { mintRequestId } from "@slipworks/contracts"
import { cookies } from "next/headers"
import { getPlane } from "./singleton.ts"

export const SESSION_COOKIE = "slipworks_session"

export async function readToken(): Promise<string | null> {
  const jar = await cookies()
  return jar.get(SESSION_COOKIE)?.value ?? null
}

export async function openSession(): Promise<{ token: string; created: boolean }> {
  const jar = await cookies()
  const current = jar.get(SESSION_COOKIE)?.value ?? null
  const session = getPlane().ensurePlayer(current, mintRequestId())
  jar.set(SESSION_COOKIE, session.token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
    secure: process.env.NODE_ENV === "production",
  })
  return { token: session.token, created: session.created }
}
