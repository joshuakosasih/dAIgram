import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'

interface Intent { id?: string; part?: string }
const intentOf = (element: ExcalidrawElement): Intent => (element.customData?.intent ?? {}) as Intent

// The thickness of a lifeline when it is drawn (src/core/sequence-layout.ts): a group stretched to a new size scales it by the
// same factor as everything else, so how thick it is now says how much the group was scaled.
const LIFELINE_WIDTH = 10
// The size of a participant's title when it is drawn.
const TITLE_SIZE = 16
const MIN_LIFELINE = 40

const touch = <T extends ExcalidrawElement>(element: T, patch: Partial<T>): T =>
  ({ ...element, ...patch, version: element.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) })

/**
 * A participant is a title box over a lifeline, in one group, so stretching it scales both. Only the lifeline should grow:
 * the title box and its text go back to the size they had, and the lifeline keeps its thickness and runs on to where the
 * group was dragged. Returns the scene to show, or null when no participant was scaled.
 */
export function withParticipantsRestored(elements: readonly ExcalidrawElement[]): ExcalidrawElement[] | null {
  const patched = new Map<string, ExcalidrawElement>()
  for (const lifeline of elements) {
    if (lifeline.isDeleted || intentOf(lifeline).part !== 'lifeline') continue
    const scale = lifeline.width / LIFELINE_WIDTH
    const lane = lifeline.groupIds[0]
    if (Math.abs(scale - 1) < 0.02 || !lane) continue
    const header = elements.find((e) => !e.isDeleted && e.type === 'rectangle' && e.groupIds[0] === lane && e.id !== lifeline.id
      && intentOf(e).part !== 'port' && Math.abs(e.y + e.height - lifeline.y) < 2)
    const title = header && elements.find((e) => e.type === 'text' && e.containerId === header.id)
    // Only a group scaled as a whole is restored: a lifeline widened alone leaves the title at its size.
    if (!header || !title || title.type !== 'text' || Math.abs(title.fontSize / TITLE_SIZE - scale) > 0.02) continue
    const [width, height] = [header.width / scale, header.height / scale]
    const centre = header.x + header.width / 2
    const bottom = lifeline.y + lifeline.height
    patched.set(header.id, touch(header, { x: centre - width / 2, width, height }))
    patched.set(lifeline.id, touch(lifeline, { x: lifeline.x + (lifeline.width - LIFELINE_WIDTH) / 2, width: LIFELINE_WIDTH, y: header.y + height, height: Math.max(MIN_LIFELINE, bottom - (header.y + height)) }))
    for (const text of elements) {
      if (text.type !== 'text' || text.containerId !== header.id) continue
      const [w, h] = [text.width / scale, text.height / scale]
      patched.set(text.id, touch(text, { fontSize: text.fontSize / scale, width: w, height: h, x: centre - w / 2, y: header.y + (height - h) / 2 }))
    }
  }
  return patched.size ? elements.map((e) => patched.get(e.id) ?? e) : null
}
