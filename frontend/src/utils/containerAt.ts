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

const REACH = 4

const boxNear = (element: ExcalidrawElement, at: Point): boolean =>
  at.x >= element.x - REACH && at.x <= element.x + element.width + REACH && at.y >= element.y - REACH && at.y <= element.y + element.height + REACH

function segmentDistance(at: Point, a: Point, b: Point): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y]
  const length = dx * dx + dy * dy
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((at.x - a.x) * dx + (at.y - a.y) * dy) / length))
  return Math.hypot(at.x - (a.x + t * dx), at.y - (a.y + t * dy))
}

// A line is under the point where its stroke is, not where its box is: a diagonal arrow's box covers much of what it crosses.
const near = (element: ExcalidrawElement, at: Point): boolean => {
  if (element.type !== 'arrow' && element.type !== 'line' && element.type !== 'freedraw') return boxNear(element, at)
  const path = (element as { points: ReadonlyArray<readonly [number, number]> }).points.map(([x, y]) => ({ x: element.x + x, y: element.y + y }))
  const reach = REACH + element.strokeWidth / 2
  return path.length === 1 ? Math.hypot(at.x - path[0]!.x, at.y - path[0]!.y) <= reach : path.slice(1).some((point, i) => segmentDistance(at, path[i]!, point) <= reach)
}

/**
 * The smallest shape that can hold text and has the point inside it, filled or not. Excalidraw finds only a filled one, and makes a
 * loose text in a see-through one. Null when something else lies over the point (a text, an arrow, an image): that is what was clicked.
 */
export function containerAt(elements: readonly ExcalidrawElement[], at: Point): ExcalidrawElement | null {
  let best: { element: ExcalidrawElement; index: number } | null = null
  for (const [index, element] of elements.entries()) {
    if (element.isDeleted || element.locked || !HOLDS_TEXT.has(element.type) || !inside(element, at)) continue
    if (!best || element.width * element.height <= best.element.width * best.element.height) best = { element, index }
  }
  if (!best) return null
  const { element: container, index: bestIndex } = best
  const covered = elements.some((element, index) => index > bestIndex && !element.isDeleted && !HOLDS_TEXT.has(element.type) && element.type !== 'frame'
    && !(element.type === 'text' && element.containerId === container.id) && near(element, at))
  return covered ? null : container
}
