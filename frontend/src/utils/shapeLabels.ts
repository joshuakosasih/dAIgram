import { touch } from './touch'
import type { ExcalidrawElement, ExcalidrawTextElement } from '@excalidraw/excalidraw/element/types'

// The editor centres a label in its box, but a cylinder's lid takes the top of a database and the left of a queue, so their
// centred labels sit in the middle of what is left. The sizes are those of src/core/shapes.ts, as is labelShift in expand-elements.ts.
export function shapeShift(box: ExcalidrawElement, textAlign = 'center', verticalAlign = 'middle'): { x: number; y: number } {
  const kind = (box.customData?.intent as { kind?: string } | undefined)?.kind
  const along = kind === 'queue' && textAlign === 'center' ? Math.min(28, box.width / 3) / 2 : 0
  const down = kind === 'database' && verticalAlign === 'middle' ? Math.min(26, box.height / 3) / 2 : 0
  const [sin, cos] = [Math.sin(box.angle), Math.cos(box.angle)]
  return { x: along * cos - down * sin, y: along * sin + down * cos }
}

/** The scene with those labels in their places, or null when all are; the label being typed (`editing`) is left alone. */
export function withShapeLabelsPlaced(elements: readonly ExcalidrawElement[], editing?: string): ExcalidrawElement[] | null {
  const byId = new Map(elements.map((e) => [e.id, e]))
  let changed = false
  const placed = elements.map((e) => {
    if (e.type !== 'text' || e.isDeleted || e.id === editing) return e
    const text = e as ExcalidrawTextElement
    const box = text.containerId ? byId.get(text.containerId) : undefined
    if (!box) return e
    const shift = shapeShift(box, text.textAlign, text.verticalAlign)
    if (!shift.x && !shift.y) return e
    // A label aligned to a side stays where the editor put it on that axis.
    const x = text.textAlign === 'center' ? box.x + (box.width - e.width) / 2 + shift.x : e.x
    const y = text.verticalAlign === 'middle' ? box.y + (box.height - e.height) / 2 + shift.y : e.y
    if (Math.abs(x - e.x) < 0.5 && Math.abs(y - e.y) < 0.5) return e
    changed = true
    return touch(e, { x, y })
  })
  return changed ? placed : null
}
