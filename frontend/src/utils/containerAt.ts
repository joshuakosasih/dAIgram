import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'

export interface Point { x: number; y: number }

const HOLDS_TEXT = new Set(['rectangle', 'ellipse', 'diamond'])

function inside(element: ExcalidrawElement, at: Point): boolean {
  const [cx, cy] = [element.x + element.width / 2, element.y + element.height / 2]
  // Undo the shape's own rotation, so the test is on an upright shape.
  const [dx, dy] = [at.x - cx, at.y - cy]
  const [cos, sin] = [Math.cos(-element.angle), Math.sin(-element.angle)]
  const [x, y] = [dx * cos - dy * sin, dx * sin + dy * cos]
  const [hw, hh] = [element.width / 2, element.height / 2]
  if (hw === 0 || hh === 0) return false
  if (element.type === 'ellipse') return (x / hw) ** 2 + (y / hh) ** 2 <= 1
  if (element.type === 'diamond') return Math.abs(x) / hw + Math.abs(y) / hh <= 1
  return Math.abs(x) <= hw && Math.abs(y) <= hh
}

/** The smallest shape that can hold text and has the point inside it, filled or not. Excalidraw finds only a filled one, and makes a loose text in a see-through one. */
export function containerAt(elements: readonly ExcalidrawElement[], at: Point): ExcalidrawElement | null {
  let best: ExcalidrawElement | null = null
  for (const element of elements) {
    if (element.isDeleted || element.locked || !HOLDS_TEXT.has(element.type) || !inside(element, at)) continue
    if (!best || element.width * element.height <= best.width * best.height) best = element
  }
  return best
}
