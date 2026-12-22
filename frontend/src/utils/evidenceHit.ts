import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import { evidenceOf } from './evidence'
import { holds, inside } from './links'

type Point = { x: number; y: number }

const pathOf = (arrow: ExcalidrawElement): Point[] =>
  ('points' in arrow ? (arrow.points as readonly (readonly [number, number])[]) : []).map(([x, y]) => ({ x: arrow.x + x, y: arrow.y + y }))

/** A shape's bottom right corner (its link icon is at the top right); an arrow's label's, or half way along a bare arrow. */
export function badgePoint(element: ExcalidrawElement, label: ExcalidrawElement | undefined): Point {
  const box = element.type === 'arrow' ? label : element
  if (box) {
    const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2]
    const [sin, cos] = [Math.sin(box.angle), Math.cos(box.angle)]
    return { x: cx + (box.width * cos - box.height * sin) / 2, y: cy + (box.width * sin + box.height * cos) / 2 }
  }
  const path = pathOf(element)
  const lengths = path.slice(1).map((p, i) => Math.hypot(p.x - path[i]!.x, p.y - path[i]!.y))
  let left = lengths.reduce((sum, l) => sum + l, 0) / 2
  const i = lengths.findIndex((l) => (l >= left ? true : ((left -= l), false)))
  if (i < 0) return { x: element.x, y: element.y }
  const share = lengths[i] ? left / lengths[i]! : 0
  return { x: path[i]!.x + (path[i + 1]!.x - path[i]!.x) * share, y: path[i]!.y + (path[i + 1]!.y - path[i]!.y) * share }
}

/** Whether a frame shows this point of what it holds: the part outside it is not drawn. */
export function shownAt(element: ExcalidrawElement, byId: ReadonlyMap<string, ExcalidrawElement>, point: Point): boolean {
  const frame = element.frameId ? byId.get(element.frameId) : undefined
  return !frame || inside(frame, point)
}

/**
 * The evidence of the topmost shape or text under the point, or of a shape that wholly holds it (a table's card under its rows);
 * a label stands for its box. A shape on top with none hides what it only partly covers.
 */
export function evidenceAt(elements: readonly ExcalidrawElement[], point: Point): ReturnType<typeof evidenceOf> {
  const byId = new Map(elements.map((e) => [e.id, e]))
  const under = elements.filter((e) => !e.isDeleted && e.type !== 'frame' && e.type !== 'arrow' && inside(e, point) && shownAt(e, byId, point))
  const top = under[under.length - 1]
  if (!top) return undefined
  const own = (e: ExcalidrawElement) => evidenceOf(('containerId' in e && e.containerId ? byId.get(e.containerId) : undefined) ?? e)
  return own(top) ?? under.reverse().slice(1).filter((o) => o.frameId === top.frameId && holds(o, top)).map(own).find(Boolean)
}
