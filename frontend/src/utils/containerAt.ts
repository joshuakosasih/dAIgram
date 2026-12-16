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

const near = (element: ExcalidrawElement, at: Point): boolean =>
  at.x >= element.x - 4 && at.x <= element.x + element.width + 4 && at.y >= element.y - 4 && at.y <= element.y + element.height + 4

/**
 * The smallest shape that can hold text and has the point inside it, filled or not. Excalidraw finds only a filled one, and makes a
 * loose text in a see-through one. Null when something else lies over the point (a text, an arrow, an image): that is what was clicked.
 */
export function containerAt(elements: readonly ExcalidrawElement[], at: Point): ExcalidrawElement | null {
  let best: ExcalidrawElement | null = null
  let bestAt = -1
  elements.forEach((element, index) => {
    if (element.isDeleted || element.locked || !HOLDS_TEXT.has(element.type) || !inside(element, at)) return
    if (!best || element.width * element.height <= best.width * best.height) { best = element; bestAt = index }
  })
  if (!best) return null
  const container: ExcalidrawElement = best
  const covered = elements.some((element, index) => index > bestAt && !element.isDeleted && !HOLDS_TEXT.has(element.type) && element.type !== 'frame'
    && !(element.type === 'text' && element.containerId === container.id) && near(element, at))
  return covered ? null : container
}
