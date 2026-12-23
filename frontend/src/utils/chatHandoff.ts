// A page of this origin can leave a message for a canvas's chat to send when it opens. Storage, not the address:
// a link from elsewhere must not be able to spend a user's key.
const KEY = 'daigram-chat-message'

export function handedMessage(canvasId: string): string | null {
  try {
    const held = JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null')
    return held?.canvas === canvasId && typeof held.message === 'string' ? held.message : null
  } catch { return null }
}

// Dropped when sent or edited; until then it waits, a reload included.
export const dropHandedMessage = (): void => window.sessionStorage.removeItem(KEY)
