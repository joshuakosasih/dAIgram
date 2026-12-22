export interface Linkable {
  id: string
  type: string
  x: number
  y: number
  width: number
  height: number
  angle?: number
  isDeleted?: boolean
  link?: string | null
  containerId?: string | null
  frameId?: string | null
  groupIds?: readonly string[]
}

export interface View { scrollX: number; scrollY: number; zoom: number }

// A link names another element as `?element=<id>`. Only one to this page is followed here: a link Excalidraw copied from
// another canvas or host is left to open as a link.
export const linkedId = (link: string | null | undefined): string | undefined => {
  if (!link) return undefined
  try {
    const url = new URL(link, window.location.href)
    return url.origin === window.location.origin && url.pathname === window.location.pathname ? url.searchParams.get('element') ?? undefined : undefined
  } catch {
    return undefined
  }
}

export const inside = (e: Linkable, point: { x: number; y: number }): boolean => {
  const [cx, cy] = [e.x + e.width / 2, e.y + e.height / 2]
  const [sin, cos] = [Math.sin(-(e.angle ?? 0)), Math.cos(-(e.angle ?? 0))]
  const [dx, dy] = [point.x - cx, point.y - cy]
  const [px, py] = [dx * cos - dy * sin, dx * sin + dy * cos]
  const [rx, ry] = [e.width / 2, e.height / 2]
  if (e.type === 'ellipse') return (px / rx) ** 2 + (py / ry) ** 2 <= 1
  if (e.type === 'diamond') return Math.abs(px) / rx + Math.abs(py) / ry <= 1
  return Math.abs(px) <= rx && Math.abs(py) <= ry
}

/** Whether a frame shows this point of what it holds: the part outside it is not drawn. */
export function shownAt(element: Linkable, byId: ReadonlyMap<string, Linkable>, point: { x: number; y: number }): boolean {
  const frame = element.frameId ? byId.get(element.frameId) : undefined
  return !frame || inside(frame, point)
}

export const holds = (outer: Linkable, e: Linkable): boolean =>
  !outer.angle && e.x >= outer.x && e.y >= outer.y && e.x + e.width <= outer.x + outer.width && e.y + e.height <= outer.y + outer.height

// The link of the topmost shape under a point. A label takes its container's, a grouped part its group's, and a shape wholly inside a
// linked one that one's; an unlinked shape on top hides what is under it.
export function linkAt(elements: readonly Linkable[], point: { x: number; y: number }): string | undefined {
  const byId = new Map(elements.map((e) => [e.id, e]))
  const ofGroup = new Map<string, string>()
  for (const e of elements) if (e.link && !e.isDeleted) for (const group of e.groupIds ?? []) ofGroup.set(group, e.link)
  for (let i = elements.length - 1; i >= 0; i--) {
    const e = elements[i]!
    if (e.isDeleted || e.type === 'frame' || e.type === 'arrow' || !inside(e, point)) continue
    if (!shownAt(e, byId, point)) continue
    const holder = e.containerId ? byId.get(e.containerId) : undefined
    const linked = e.link ?? holder?.link ?? (e.groupIds ?? holder?.groupIds ?? []).map((group) => ofGroup.get(group)).find(Boolean)
    if (linked) return linked
    return elements.slice(0, i).reverse().find((o) => !o.isDeleted && o.link && o.type !== 'frame' && o.type !== 'arrow' && o.frameId === e.frameId && holds(o, e))?.link ?? undefined
  }
  return undefined
}
