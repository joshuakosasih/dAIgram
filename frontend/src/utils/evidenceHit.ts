import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import { evidenceOf } from './evidence'
import { holds, inside, shownAt } from './links'

type Point = { x: number; y: number }

const pathOf = (arrow: ExcalidrawElement): Point[] =>
  ('points' in arrow ? (arrow.points as readonly (readonly [number, number])[]) : []).map(([x, y]) => ({ x: arrow.x + x, y: arrow.y + y }))

/** A shape's bottom right corner (its link icon is at the top right); the right end of an arrow's label, or half way along a bare arrow. */
export function badgePoint(element: ExcalidrawElement, label: ExcalidrawElement | undefined): Point {
  const box = element.type === 'arrow' ? label : element
  if (box) {
    const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2]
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

const onLine = (e: ExcalidrawElement, point: Point, reach: number): boolean =>
  drawnPath(e).some((p, i, path) => i > 0 && distance(point, path[i - 1]!, p) <= reach)

/**
 * The evidence of the topmost shape or text under the point, or of a shape that wholly holds it (a table's card under its rows);
 * a label stands for its box. A shape on top with none hides what it only partly covers. An arrow or line with evidence within
 * `reach` of the point wins over a shape below it, and over a see-through one above it.
 */
export function evidenceAt(elements: readonly ExcalidrawElement[], point: Point, reach: number): ReturnType<typeof evidenceOf> {
  const byId = new Map(elements.map((e) => [e.id, e]))
  const under = elements.filter((e) => !e.isDeleted && e.type !== 'frame' && e.type !== 'arrow' && e.type !== 'line' && inside(e, point) && shownAt(e, byId, point))
  const top = under[under.length - 1]
  const line = [...elements].reverse().find((e) => !e.isDeleted && (e.type === 'arrow' || e.type === 'line') && evidenceOf(e) && onLine(e, point, reach) && shownAt(e, byId, point))
  const surface = top && 'containerId' in top && top.containerId ? byId.get(top.containerId) : top
  if (line && (!top || surface?.backgroundColor === 'transparent' || elements.indexOf(line) > elements.indexOf(top))) return evidenceOf(line)
  if (!top) return undefined
  const own = (e: ExcalidrawElement) => evidenceOf(('containerId' in e && e.containerId ? byId.get(e.containerId) : undefined) ?? e)
  return own(top) ?? under.reverse().slice(1).filter((o) => o.frameId === top.frameId && holds(o, top)).map(own).find(Boolean)
}
