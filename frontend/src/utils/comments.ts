export interface CommentMessage {
  from: 'user' | 'agent'
  text: string
  at: string
}

export interface CanvasComment {
  id: string
  number?: number
  x: number
  y: number
  anchorElementId?: string
  dx?: number
  dy?: number
  status: 'open' | 'resolved'
  messages: CommentMessage[]
  createdAt: string
  updatedAt: string
}

export interface Point {
  x: number
  y: number
}

type Placed = Point & {
  id: string
  type: string
  width: number
  height: number
  isDeleted?: boolean
  points?: readonly (readonly [number, number])[]
  containerId?: string | null
}

// An arrow, line or stroke is hit near its path only: its bounding box is mostly empty space.
const PATH_TYPES = new Set(['arrow', 'line', 'freedraw'])

function distanceToPath(path: NonNullable<Placed['points']>, origin: Point, point: Point): number {
  let nearest = Infinity
  for (let i = 0; i < path.length; i++) {
    const [ax, ay] = [origin.x + path[i]![0], origin.y + path[i]![1]]
    const [bx, by] = path[i + 1] ? [origin.x + path[i + 1]![0], origin.y + path[i + 1]![1]] : [ax, ay]
    const length = (bx - ax) ** 2 + (by - ay) ** 2
    const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - ax) * (bx - ax) + (point.y - ay) * (by - ay)) / length))
    nearest = Math.min(nearest, Math.hypot(point.x - (ax + t * (bx - ax)), point.y - (ay + t * (by - ay))))
  }
  return nearest
}

export function pinPoint(comment: CanvasComment, anchor?: Point): Point {
  return anchor ? { x: anchor.x + (comment.dx ?? 0), y: anchor.y + (comment.dy ?? 0) } : { x: comment.x, y: comment.y }
}

export function elementAt(elements: readonly Placed[], point: Point, reach: number): string | undefined {
  // A frame is stacked above what was drawn before it, so it counts only where it holds nothing.
  let frame: string | undefined
  for (let i = elements.length - 1; i >= 0; i--) {
    const e = elements[i]!
    if (e.isDeleted) continue
    if (PATH_TYPES.has(e.type)) {
      if (e.points && distanceToPath(e.points, e, point) <= reach) return e.id
      continue
    }
    if (point.x < e.x || point.x > e.x + e.width || point.y < e.y || point.y > e.y + e.height) continue
    // A label the editor built from a shape's `label` is unknown to the server until the next sync.
    if (e.type !== 'frame' && e.type !== 'magicframe') return e.containerId ?? e.id
    frame ??= e.id
  }
  return frame
}

// A stale response must not overwrite a newer WebSocket update.
export function upsertComment(list: CanvasComment[], comment: CanvasComment): CanvasComment[] {
  const index = list.findIndex((c) => c.id === comment.id)
  if (index === -1) return [...list, comment]
  if (list[index]!.updatedAt > comment.updatedAt) return list
  const next = [...list]
  next[index] = comment
  return next
}

export interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

type Side = 'right' | 'left' | 'below' | 'above'

interface Placement {
  left: number
  top: number
  side: Side
  // Offset of the tail along the bubble edge.
  tail: number
}

// Picks the cheapest of right, left, below and above (in that order on ties): covering another pin costs most,
// so no pin becomes unclickable; leaving the screen costs a point per pixel; covering the commented element a little.
export function placeBubble(
  pin: Point,
  size: { width: number; height: number },
  bounds: { width: number; height: number },
  avoid: readonly Point[],
  obstacles: readonly Rect[]
): Placement {
  const gap = 16
  const margin = 8
  const candidates: [Side, number, number][] = [
    ['right', pin.x + gap, pin.y - 28],
    ['left', pin.x - gap - size.width, pin.y - 28],
    ['below', pin.x - size.width / 2, pin.y + gap],
    ['above', pin.x - size.width / 2, pin.y - gap - size.height]
  ]
  const covered = (left: number, top: number): number =>
    avoid.filter((p) => p.x >= left - 13 && p.x <= left + size.width + 13 && p.y >= top - 13 && p.y <= top + size.height + 13).length
  const hidden = (left: number, top: number): number =>
    obstacles.reduce((area, r) =>
      area + Math.max(0, Math.min(r.right, left + size.width) - Math.max(r.left, left)) *
             Math.max(0, Math.min(r.bottom, top + size.height) - Math.max(r.top, top)), 0) / 100
  const overflow = (left: number, top: number): number =>
    Math.max(0, margin - left) + Math.max(0, margin - top) +
    Math.max(0, left + size.width + margin - bounds.width) + Math.max(0, top + size.height + margin - bounds.height) +
    covered(left, top) * 10000 + hidden(left, top)

  let best = candidates[0]!
  for (const candidate of candidates) {
    if (overflow(candidate[1], candidate[2]) < overflow(best[1], best[2])) best = candidate
  }
  const [side, rawLeft, rawTop] = best
  const clamp = (value: number, size_: number, limit: number): number =>
    Math.max(margin, Math.min(value, limit - size_ - margin))
  const left = clamp(rawLeft, size.width, bounds.width)
  const top = clamp(rawTop, size.height, bounds.height)
  const along = side === 'right' || side === 'left' ? pin.y - top : pin.x - left
  const length = side === 'right' || side === 'left' ? size.height : size.width
  return { left, top, side, tail: Math.max(14, Math.min(along, length - 14)) }
}
