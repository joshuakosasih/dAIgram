export interface Linkable {
  id: string
  type: string
  x: number
  y: number
  width: number
  height: number
  isDeleted?: boolean
  link?: string | null
  containerId?: string | null
}

export interface View { scrollX: number; scrollY: number; zoom: number }

// A link names another element as `?element=<id>`, with or without a host (Excalidraw's own links carry one).
export const linkedId = (link: string | null | undefined): string | undefined => {
  const found = /[?&]element=([^&#]+)/.exec(link ?? '')
  return found ? decodeURIComponent(found[1]!) : undefined
}

// The link under a point: the topmost shape with one, or the shape that holds the label under it.
export function linkAt(elements: readonly Linkable[], point: { x: number; y: number }): string | undefined {
  const byId = new Map(elements.map((e) => [e.id, e]))
  for (let i = elements.length - 1; i >= 0; i--) {
    const e = elements[i]!
    if (e.isDeleted || e.type === 'frame' || e.type === 'arrow') continue
    if (point.x < e.x || point.x > e.x + e.width || point.y < e.y || point.y > e.y + e.height) continue
    const link = e.link ?? (e.containerId ? byId.get(e.containerId)?.link : undefined)
    if (link) return link
  }
  return undefined
}
