import { convertToExcalidrawElements } from '@excalidraw/excalidraw'
import { touch } from './touch'
import type { ExcalidrawElement, ExcalidrawTextElement } from '@excalidraw/excalidraw/element/types'

// A subtext is a text in its shape's group; a text background is a canvas-coloured box the text is the label of.

const SUBTEXT_SIZE = 14
const SUBTEXT_COLOUR = '#868e96'
const GAP = 4
const SHAPE_PAD = 8
// Close to the text: the editor keeps 5 px clear round a label inside its box, so a box of less would wrap or grow.
const PAD_X = 6
const PAD_Y = 5

const newId = (): string => Math.random().toString(36).slice(2, 12)
const data = (e: ExcalidrawElement): Record<string, unknown> => (e.customData ?? {}) as Record<string, unknown>

export const subtextOf = (elements: readonly ExcalidrawElement[], shapeId: string): ExcalidrawTextElement | undefined =>
  elements.find((e): e is ExcalidrawTextElement => e.type === 'text' && !e.isDeleted && data(e).subtextOf === shapeId)

/** The box this text is the label of, when that box is only its background. */
export const backgroundOf = (elements: readonly ExcalidrawElement[], text: ExcalidrawElement): ExcalidrawElement | undefined =>
  text.type === 'text' && (text as ExcalidrawTextElement).containerId
    ? elements.find((e) => e.id === (text as ExcalidrawTextElement).containerId && !e.isDeleted && data(e).textBackgroundOf === text.id)
    : undefined

const SUBTEXT_STYLE = { fontSize: SUBTEXT_SIZE, textAlign: 'center', strokeColor: SUBTEXT_COLOUR } as const

const subtextElement = (id: string | undefined, text: string, shape: ExcalidrawElement): ExcalidrawTextElement => {
  const [made] = convertToExcalidrawElements([{
    type: 'text', ...(id ? { id } : {}), x: 0, y: 0, text, ...SUBTEXT_STYLE, frameId: shape.frameId, customData: { subtextOf: shape.id }
  }] as Parameters<typeof convertToExcalidrawElements>[0], { regenerateIds: false })
  return made as ExcalidrawTextElement
}

const middle = (e: ExcalidrawElement): [number, number] => [e.x + e.width / 2, e.y + e.height / 2]

/** What a subtext remembers of its shape, to follow it: where the shape's middle was, and where its own middle was against that. */
const stamp = (sub: ExcalidrawTextElement, shape: ExcalidrawElement): ExcalidrawTextElement => {
  const [cx, cy] = middle(shape)
  const [sx, sy] = middle(sub)
  return { ...sub, customData: { ...(sub.customData ?? {}), subtextOf: shape.id, at: [cx, cy], off: [sx - cx, sy - cy] } }
}

/** The scene with a subtext under the label of the shape: the shape grows if it has no room for it. */
export function withSubtextAdded(elements: readonly ExcalidrawElement[], shape: ExcalidrawElement, text: string): { scene: ExcalidrawElement[]; added: string } {
  const label = elements.find((e): e is ExcalidrawTextElement => e.type === 'text' && !e.isDeleted && e.containerId === shape.id)
  const sub = subtextElement(undefined, text, shape)
  const cx = shape.x + shape.width / 2
  // The label stays where it is, in the middle; the subtext goes under it.
  const labelBottom = label ? shape.y + shape.height / 2 + label.height / 2 : shape.y + shape.height / 2 - sub.height / 2 - GAP
  const top = labelBottom + GAP
  const room = shape.y + shape.height - SHAPE_PAD - (top + sub.height)
  const grow = room < 0 ? -room * 2 : 0
  const height = shape.height + grow
  const [shapeY, labelY] = [shape.y - grow / 2, label ? shape.y - grow / 2 + height / 2 - label.height / 2 : 0]
  const grown = touch(shape, { y: shapeY, height })
  const scene = elements.map((e) => {
    if (e.id === shape.id) return grown
    if (label && e.id === label.id) return touch(e, { y: labelY })
    return e
  })
  const placed = stamp(touch(sub, { x: cx - sub.width / 2, y: (label ? labelY + label.height : labelBottom) + GAP }), grown)
  // Right after its shape, so it is drawn on top of it.
  const at = scene.findIndex((e) => e.id === shape.id)
  return { scene: [...scene.slice(0, at + 1), placed, ...scene.slice(at + 1)], added: sub.id }
}

/** The scene with the subtext of the shape set to `text`: added, changed (it keeps its middle), or removed when `text` is empty. */
export function withSubtext(elements: readonly ExcalidrawElement[], shape: ExcalidrawElement, text: string): { scene: ExcalidrawElement[]; added?: string } {
  const current = subtextOf(elements, shape.id)
  if (!text.trim()) return { scene: current ? elements.map((e) => (e.id === current.id ? touch(e, { isDeleted: true }) : e)) : [...elements] }
  if (!current) return withSubtextAdded(elements, shape, text.trim())
  if (current.text === text.trim()) return { scene: [...elements] }
  const made = subtextElement(current.id, text.trim(), shape)
  const middle = { x: current.x + current.width / 2, y: current.y + current.height / 2 }
  const changed = { ...current, text: made.text, originalText: made.originalText, width: made.width, height: made.height, x: middle.x - made.width / 2, y: middle.y - made.height / 2 }
  return { scene: elements.map((e) => (e.id === current.id ? touch(current, changed) : e)) }
}

const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.5

/**
 * The scene with each subtext where its shape has taken it, and gone with a shape that is gone (and back with it, on an undo); null when
 * none needed it. A subtext remembers where its shape's middle was and where its own was against it, so a moved or resized shape carries
 * it along, one the user has moved is left where it is, and one moved together with its shape is not moved twice. A shape has one
 * subtext: another that points at it, a copy made with a duplicate, is left as a text of its own.
 */
export function withSubtextsFollowing(elements: readonly ExcalidrawElement[]): ExcalidrawElement[] | null {
  const byId = new Map(elements.map((e) => [e.id, e]))
  const subtextId = (e: ExcalidrawElement): string | undefined => (e.type === 'text' && typeof data(e).subtextOf === 'string' ? (data(e).subtextOf as string) : undefined)
  const owner = new Map<string, ExcalidrawElement>()
  for (const e of elements) {
    const shape = !e.isDeleted && subtextId(e) ? byId.get(subtextId(e)!) : undefined
    if (!shape) continue
    const taken = owner.get(shape.id)
    const [c, d] = [middle(shape), taken ? middle(taken) : null]
    const distance = (m: [number, number]): number => Math.hypot(m[0] - c[0], m[1] - c[1])
    if (!taken || distance(middle(e)) < distance(d!)) owner.set(shape.id, e)
  }
  let changed = false
  const next = elements.map((e) => {
    const shapeId = subtextId(e)
    if (!shapeId) return e
    const shape = byId.get(shapeId)
    if (e.isDeleted) {
      if (data(e).gone !== true || !shape || shape.isDeleted) return e
      changed = true
      const { gone: _gone, ...kept } = data(e)
      return stamp(touch(e as ExcalidrawTextElement, { isDeleted: false, customData: kept }), shape)
    }
    if (!shape || shape.isDeleted) { changed = true; return touch(e, { isDeleted: true, customData: { ...data(e), gone: true } }) }
    if (owner.get(shape.id) !== e) {
      changed = true
      const { subtextOf: _of, at: _at, off: _off, ...kept } = data(e)
      return touch(e, { customData: kept })
    }
    const [cx, cy] = middle(shape)
    const [sx, sy] = middle(e)
    const at = data(e).at as [number, number] | undefined
    const off = data(e).off as [number, number] | undefined
    // The shape has moved while the subtext did not go with it: put it back at its place against the shape.
    const left = at && off && !(near(cx, at[0]) && near(cy, at[1])) && !(near(sx - cx, off[0]) && near(sy - cy, off[1]))
    const placed = left ? touch(e as ExcalidrawTextElement, { x: e.x + cx + off![0] - sx, y: e.y + cy + off![1] - sy, frameId: shape.frameId }) : touch(e as ExcalidrawTextElement, { frameId: shape.frameId })
    const stamped = stamp(placed, shape)
    const stamps = stamped.customData as { at: [number, number]; off: [number, number] }
    const same = !left && at && off && near(at[0], stamps.at[0]) && near(at[1], stamps.at[1]) && near(off[0], stamps.off[0]) && near(off[1], stamps.off[1]) && e.frameId === shape.frameId
    if (same) return e
    changed = true
    return stamped
  })
  return changed ? next : null
}

/** The scene with a filled box behind the text (in `fill`, the colour of the canvas), or with that box taken away. */
export function withTextBackground(elements: readonly ExcalidrawElement[], text: ExcalidrawTextElement, on: boolean, fill: string): ExcalidrawElement[] {
  const box = backgroundOf(elements, text)
  if (!on) {
    if (!box) return [...elements]
    return elements.map((e) => (e.id === box.id ? touch(e, { isDeleted: true }) : e.id === text.id ? touch(e, { containerId: null }) : e))
  }
  if (box || text.containerId) return [...elements]
  const [made] = convertToExcalidrawElements([{
    type: 'rectangle', x: text.x - PAD_X, y: text.y - PAD_Y, width: text.width + 2 * PAD_X, height: text.height + 2 * PAD_Y,
    backgroundColor: fill, fillStyle: 'solid', strokeColor: 'transparent', roughness: 0, roundness: { type: 3 }, groupIds: text.groupIds,
    frameId: text.frameId, customData: { textBackgroundOf: text.id }
  }] as Parameters<typeof convertToExcalidrawElements>[0])
  const container = touch(made!, { boundElements: [{ type: 'text', id: text.id }] })
  const at = elements.findIndex((e) => e.id === text.id)
  // The box is drawn first, so the text is on top of it.
  const scene = elements.map((e) => (e.id === text.id ? touch(e as ExcalidrawTextElement, { containerId: made!.id, textAlign: 'center', verticalAlign: 'middle' }) : e))
  return [...scene.slice(0, at), container, ...scene.slice(at)]
}

/** The one element the actions are for: a label counts for its box, a background for its text, a subtext for its shape when that is selected too. */
export function actionTarget(elements: readonly ExcalidrawElement[], selected: Readonly<Record<string, boolean>>): ExcalidrawElement | undefined {
  const byId = new Map(elements.map((e) => [e.id, e]))
  const owners = new Set<string>()
  for (const e of elements) {
    if (!selected[e.id] || e.isDeleted) continue
    let owner: ExcalidrawElement = e
    const backed = data(e).textBackgroundOf
    if (typeof backed === 'string') owner = byId.get(backed) ?? e
    else if (e.type === 'text') {
      const text = e as ExcalidrawTextElement
      const holder = text.containerId ? byId.get(text.containerId) : undefined
      if (holder && data(holder).textBackgroundOf !== text.id) owner = holder
      const shape = data(text).subtextOf
      if (typeof shape === 'string' && selected[shape]) continue
    }
    owners.add(owner.id)
  }
  return owners.size === 1 ? byId.get([...owners][0]!) : undefined
}
