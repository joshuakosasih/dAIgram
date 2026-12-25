import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import { evidenceOf } from './evidence'
import { holds, inside, shownAt } from './links'

type Point = { x: number; y: number }

const pathOf = (arrow: ExcalidrawElement): Point[] =>
  ('points' in arrow ? (arrow.points as readonly (readonly [number, number])[]) : []).map(([x, y]) => ({ x: arrow.x + x, y: arrow.y + y }))

// Where the editor centres an arrow's label. The bound text's own x and y are left behind when the arrow moves.
function middleOf(arrow: ExcalidrawElement): Point {
  const path = pathOf(arrow)
  const mid = Math.floor(path.length / 2)
  if (path.length % 2 === 1) return path[mid]!
  const [a, b] = [path[mid - 1]!, path[mid]!]
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

/** A shape's bottom right corner (its link icon is at the top right); the right end of an arrow's label, or half way along a bare arrow. */
export function badgePoint(element: ExcalidrawElement, label: ExcalidrawElement | undefined): Point {
  const box = element.type === 'arrow' ? label : element
  if (box) {
    const { x: cx, y: cy } = element.type === 'arrow' ? middleOf(element) : { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    const [sin, cos] = [Math.sin(box.angle), Math.cos(box.angle)]
    const down = element.type === 'arrow' ? 0 : box.height
    return { x: cx + (box.width * cos - down * sin) / 2, y: cy + (box.width * sin + down * cos) / 2 }
  }
  const path = pathOf(element)
  const lengths = path.slice(1).map((p, i) => Math.hypot(p.x - path[i]!.x, p.y - path[i]!.y))
  let left = lengths.reduce((sum, l) => sum + l, 0) / 2
  const i = lengths.findIndex((l) => (l >= left ? true : ((left -= l), false)))
  if (i < 0) return { x: element.x, y: element.y }
  const share = lengths[i] ? left / lengths[i]! : 0
  return { x: path[i]!.x + (path[i + 1]!.x - path[i]!.x) * share, y: path[i]!.y + (path[i + 1]!.y - path[i]!.y) * share }
}

/** The line as it is drawn: a rounded one is a curve through its points (rough.js's Catmull-Rom), away from the straight segments. */
function drawnPath(arrow: ExcalidrawElement): Point[] {
  const path = pathOf(arrow)
  if (!arrow.roundness || (arrow as { elbowed?: boolean }).elbowed || path.length < 3) return path
  return path.slice(1).flatMap((end, i) => {
    const [a, b, c, d] = [path[i - 1] ?? path[i]!, path[i]!, end, path[i + 2] ?? end]
    return Array.from({ length: 9 }, (_, step) => {
      const t = step / 8
      const at = (k: 'x' | 'y'): number => {
        const [p, q] = [b[k] + (c[k] - a[k]) / 6, c[k] + (b[k] - d[k]) / 6]
        return (1 - t) ** 3 * b[k] + 3 * (1 - t) ** 2 * t * p + 3 * (1 - t) * t ** 2 * q + t ** 3 * c[k]
      }
      return { x: at('x'), y: at('y') }
    })
  })
}

function distance(point: Point, a: Point, b: Point): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y]
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy)
}

const isLinear = (e: ExcalidrawElement): boolean => e.type === 'arrow' || e.type === 'line'

function isClosed(e: ExcalidrawElement): boolean {
  const path = pathOf(e)
  const [first, last] = [path[0], path[path.length - 1]]
  return path.length > 2 && Math.hypot(first!.x - last!.x, first!.y - last!.y) <= 8
}

/** A closed line with a fill is drawn as a shape (the body of a database, a polygon), and covers what is under it. */
const isFilled = (e: ExcalidrawElement): boolean => e.type === 'line' && e.backgroundColor !== 'transparent' && isClosed(e)

/** The drawn path, and the point turned back by the element's angle about the middle of that path's bounds. */
function unturned(e: ExcalidrawElement, point: Point): { path: Point[]; at: Point } {
  const path = drawnPath(e)
  const xs = path.map((p) => p.x)
  const ys = path.map((p) => p.y)
  const [cx, cy] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]
  const [sin, cos] = [Math.sin(-e.angle), Math.cos(-e.angle)]
  return { path, at: { x: cx + (point.x - cx) * cos - (point.y - cy) * sin, y: cy + (point.x - cx) * sin + (point.y - cy) * cos } }
}

function lineDistance(e: ExcalidrawElement, point: Point): number {
  const { path, at } = unturned(e, point)
  return Math.min(...path.slice(1).map((p, i) => distance(at, path[i]!, p)))
}

/** Whether the point is within a closed line: its x and y are where it starts, not the top left, so `inside` does not do. */
function inPolygon(e: ExcalidrawElement, point: Point): boolean {
  const { path, at } = unturned(e, point)
  return path.filter((a, i) => {
    const b = path[(i + 1) % path.length]!
    return a.y > at.y !== b.y > at.y && at.x < a.x + ((at.y - a.y) / (b.y - a.y)) * (b.x - a.x)
  }).length % 2 === 1
}

/**
 * The evidence of the topmost shape or text under the point, or of a shape that wholly holds it (a table's card under its rows);
 * a label stands for its box. A shape on top with none hides what it only partly covers. An arrow or line with evidence within
 * `reach` of the point comes first, unless something filled or a picture covers it there; of several, the nearest.
 */
export function evidenceAt(elements: readonly ExcalidrawElement[], point: Point, reach: number): ReturnType<typeof evidenceOf> {
  const byId = new Map(elements.map((e) => [e.id, e]))
  const under = elements.filter((e) => !e.isDeleted && e.type !== 'frame' && (isLinear(e) ? isFilled(e) && inPolygon(e, point) : inside(e, point)) && shownAt(e, byId, point))
  // A text's background and an open drawing's are not painted.
  const covering = under.filter((e) => e.type === 'image' || (e.backgroundColor !== 'transparent' && e.type !== 'text' && (e.type !== 'freedraw' || isClosed(e))))
  const above = covering.length ? elements.indexOf(covering[covering.length - 1]!) : -1
  let nearest: { element: ExcalidrawElement; away: number } | undefined
  for (const element of elements.slice(above + 1)) {
    if (element.isDeleted || !isLinear(element) || !evidenceOf(element) || !shownAt(element, byId, point)) continue
    const away = lineDistance(element, point)
    // Later is higher in the stack, so it takes a tie.
    if (away <= (nearest?.away ?? reach)) nearest = { element, away }
  }
  if (nearest) return evidenceOf(nearest.element)
  const top = under[under.length - 1]
  if (!top) return undefined
  const own = (e: ExcalidrawElement) => evidenceOf(('containerId' in e && e.containerId ? byId.get(e.containerId) : undefined) ?? e)
  return own(top) ?? under.reverse().slice(1).filter((o) => o.frameId === top.frameId && holds(o, top)).map(own).find(Boolean)
}
