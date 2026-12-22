import { touch } from './touch'
import type { ExcalidrawElement, ExcalidrawTextElement } from '@excalidraw/excalidraw/element/types'

// The editor centres a label in its box, but a cylinder's lid takes the top of a database and the left of a queue, so their
// labels sit in the middle of what is left. The sizes are those of src/core/shapes.ts, as is labelShift in expand-elements.ts.
const shiftOf = (box: ExcalidrawElement): { x: number; y: number } | undefined => {
  const kind = (box.customData?.intent as { kind?: string } | undefined)?.kind
  if (kind === 'database') return { x: 0, y: Math.min(26, box.height / 3) / 2 }
  if (kind === 'queue') return { x: Math.min(28, box.width / 3) / 2, y: 0 }
  return undefined
}

/** The scene with those labels in their places, or null when all are; the label being typed (`editing`) is left alone. */
export function withShapeLabelsPlaced(elements: readonly ExcalidrawElement[], editing?: string): ExcalidrawElement[] | null {
  const byId = new Map(elements.map((e) => [e.id, e]))
  let changed = false
  const placed = elements.map((e) => {
    if (e.type !== 'text' || e.isDeleted || e.id === editing) return e
    const box = (e as ExcalidrawTextElement).containerId ? byId.get((e as ExcalidrawTextElement).containerId!) : undefined
    const shift = box && shiftOf(box)
    if (!box || !shift) return e
    const [x, y] = [box.x + (box.width - e.width) / 2 + shift.x, box.y + (box.height - e.height) / 2 + shift.y]
    if (Math.abs(x - e.x) < 0.5 && Math.abs(y - e.y) < 0.5) return e
    changed = true
    return touch(e, { x, y })
  })
  return changed ? placed : null
}
