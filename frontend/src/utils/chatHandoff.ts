// A page of this origin can leave a message for a canvas's chat to send when it opens. Storage, not the address:
// a link from elsewhere must not be able to spend a user's key.
const KEY = 'daigram-chat-message'

export function handedMessage(canvasId: string): string | null {
  try {
    const held = JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null')
    return held?.canvas === canvasId && typeof held.message === 'string' ? held.message : null
  } catch { return null }
}

// Taken when it is sent: until a model is connected it waits, a reload included.
export function dropHandedMessage(canvasId: string): void {
  if (handedMessage(canvasId) === null) return
  try { window.sessionStorage.removeItem(KEY) } catch { /* nothing was stored */ }
}
