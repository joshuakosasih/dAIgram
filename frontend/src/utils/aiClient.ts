import { ownHeaders } from './aiSettings'
import type { OwnModel } from './aiSettings'

export interface AiStatus {
  enabled: boolean
  provider?: string
  model?: string
  reason?: string
  // The status request itself failed: the server has not said it has no model.
  unreachable?: boolean
  busy: boolean
}

export type AiEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string; isError: boolean; detail?: string; canvas?: string }
  | { type: 'steer'; text: string; read: boolean }
  | { type: 'done'; steps: number; stopped: boolean }
  | { type: 'error'; message: string }

export interface Turn {
  role: 'user' | 'assistant'
  text: string
}

export interface Picture {
  mediaType: 'image/png' | 'image/jpeg'
  data: string
}

export async function fetchAiStatus(base: string): Promise<AiStatus> {
  const response = await fetch(`${base}/api/ai/status`)
  if (!response.ok) throw new Error(`The AI status request failed (${response.status})`)
  return response.json()
}

export interface StartedRun {
  runId: string
  // What lets this page, and no other, add to the run.
  key: string
  ratingUrl?: string
}

// The server's own message (busy, bad frame, not configured) is what the user needs to see.
export async function startRun(base: string, own: OwnModel | null, message: string, frame: string | undefined, history: Turn[], picture?: Picture): Promise<StartedRun> {
  const response = await fetch(`${base}/api/ai/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...ownHeaders(own) },
    body: JSON.stringify({ message, ...(frame ? { frame } : {}), history, ...(picture ? { picture } : {}) })
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error ?? `The run could not start (${response.status})`)
  return { runId: body.runId, key: body.key, ratingUrl: body.ratingUrl }
}

// Not EventSource: it reconnects on its own, and a reconnect would replay the whole run into the chat again.
export async function streamRun(base: string, runId: string, onEvent: (event: AiEvent) => void, signal: AbortSignal): Promise<void> {
  const response = await fetch(`${base}/api/ai/runs/${runId}/events`, { signal })
  if (!response.ok || !response.body) throw new Error(`The run's events could not be read (${response.status})`)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const emit = (block: string): void => {
    for (const line of block.split('\n')) {
      if (!line.startsWith('data:')) continue
      let event: AiEvent
      try { event = JSON.parse(line.slice(5)) } catch { throw new Error('The run sent an event that could not be read') }
      onEvent(event)
    }
  }
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      buffer = (buffer + decoder.decode(value, { stream: !done })).replace(/\r\n/g, '\n')
      let end: number
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        emit(buffer.slice(0, end))
        buffer = buffer.slice(end + 2)
      }
      if (done) { emit(buffer); return }
    }
  } finally {
    void reader.cancel().catch(() => undefined)
  }
}

export async function steerRun(base: string, { runId, key }: StartedRun, message: string): Promise<void> {
  const response = await fetch(`${base}/api/ai/runs/${runId}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, key }) })
  if (response.ok) return
  const body = await response.json().catch(() => ({}))
  throw new Error(body.error ?? `The message could not be added (${response.status})`)
}

// keepalive: a stop sent as the tab closes must still arrive.
export function stopRun(base: string, runId: string): Promise<unknown> {
  return fetch(`${base}/api/ai/runs/${runId}/stop`, { method: 'POST', keepalive: true }).catch(() => undefined)
}
