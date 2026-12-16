import { randomUUID } from "node:crypto"
import { mintRequestId } from "@slipworks/contracts"
import { createUIMessageStream, createUIMessageStreamResponse } from "ai"
import { PlaneError } from "@/lib/errors.ts"
import { completeRuntime } from "@/lib/nexus.ts"
import { readToken } from "@/lib/session.ts"
import { getPlane } from "@/lib/singleton.ts"
import { runTurn } from "@/lib/turn.ts"

export const dynamic = "force-dynamic"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function lastUserText(body: unknown): string {
  if (!isRecord(body) || !Array.isArray(body.messages)) return ""
  for (let index = body.messages.length - 1; index >= 0; index -= 1) {
    const message = body.messages[index]
    if (!isRecord(message) || message.role !== "user" || !Array.isArray(message.parts)) continue
    const text = message.parts
      .filter(isRecord)
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("")
    if (text.trim()) return text
  }
  return ""
}

function priorRunId(body: unknown): string | null {
  if (!isRecord(body) || !Array.isArray(body.messages)) return null
  for (let index = body.messages.length - 1; index >= 0; index -= 1) {
    const message = body.messages[index]
    if (!isRecord(message) || message.role !== "assistant" || !Array.isArray(message.parts)) continue
    for (const part of message.parts) {
      if (!isRecord(part) || part.type !== "data-nexus" || !isRecord(part.data)) continue
      if (typeof part.data.run_id === "string") return part.data.run_id
    }
  }
  return null
}

export async function POST(request: Request) {
  const requestId = mintRequestId()
  const token = await readToken()
  if (!token) {
    return Response.json({ error: { code: "unauthorized", message: "Sign in is required.", request_id: requestId } }, { status: 401 })
  }
  let payload: unknown
  try {
    payload = await request.json()
  } catch {
    return Response.json({ error: { code: "invalid", message: "ask body is invalid", request_id: requestId } }, { status: 400 })
  }
  const text = lastUserText(payload)
  const inputMode = isRecord(payload) && payload.inputMode === "voice" ? "voice" : "text"
  const plane = getPlane()
  try {
    const turn = await runTurn(
      plane,
      token,
      { text, inputMode, runId: priorRunId(payload) },
      requestId,
      (input) => completeRuntime({ purpose: "catalog_note", input }),
    )
    plane.noteRuntime(token, requestId, `chat-${randomUUID()}`)
    const stream = createUIMessageStream({
      execute({ writer }) {
        const textId = "reply"
        writer.write({ type: "start" })
        writer.write({ type: "start-step" })
        for (const tool of turn.tools) {
          const toolCallId = `${tool.name}-${turn.run_id}-${requestId.slice(-6)}`
          writer.write({
            type: "tool-input-available",
            toolCallId,
            toolName: tool.name,
            input: { summary: tool.summary },
          })
          if (tool.state === "error") {
            writer.write({ type: "tool-output-error", toolCallId, errorText: tool.summary })
          } else {
            writer.write({
              type: "tool-output-available",
              toolCallId,
              output: { summary: tool.summary, duration_ms: tool.duration_ms },
            })
          }
        }
        writer.write({ type: "text-start", id: textId })
        writer.write({ type: "text-delta", id: textId, delta: turn.reply })
        writer.write({ type: "text-end", id: textId })
        writer.write({
          type: "data-nexus",
          data: {
            run_id: turn.run_id,
            booking_id: turn.booking_id,
            latency_ms: turn.nexus.latency_ms,
            live: turn.nexus.live,
            response_model: turn.nexus.response_model,
            notice: turn.notice,
            code: turn.code,
            plan: turn.plan,
          },
        })
        writer.write({ type: "finish-step" })
        writer.write({ type: "finish", finishReason: "stop" })
      },
    })
    console.log(JSON.stringify({ level: "info", request_id: requestId, path: "/api/chat", status: 200 }))
    return createUIMessageStreamResponse({ stream })
  } catch (error) {
    const status = error instanceof PlaneError ? error.status : 500
    const message = error instanceof PlaneError ? error.message : "the yard could not finish that"
    console.log(JSON.stringify({ level: "info", request_id: requestId, path: "/api/chat", status }))
    return Response.json({ error: { code: "invalid", message, request_id: requestId } }, { status })
  }
}
