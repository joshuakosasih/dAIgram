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

/** Where the shape's centre is when its subtext is next to it, so the subtext can follow when it moves. */
const stamp = (sub: ExcalidrawTextElement, shape: ExcalidrawElement): ExcalidrawTextElement =>
  ({ ...sub, customData: { ...(sub.customData ?? {}), subtextOf: shape.id, at: [shape.x + shape.width / 2, shape.y + shape.height / 2] } })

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

/**
 * The scene with each subtext where its shape has taken it, and gone with a shape that is gone; null when none needed it. A subtext
 * remembers the middle of its shape, so a moved or resized shape carries it along, and one the user has moved is left where it is.
 */
export function withSubtextsFollowing(elements: readonly ExcalidrawElement[]): ExcalidrawElement[] | null {
  const byId = new Map(elements.map((e) => [e.id, e]))
  let changed = false
  const next = elements.map((e) => {
    const shapeId = e.type === 'text' && !e.isDeleted ? data(e).subtextOf : undefined
    if (typeof shapeId !== 'string') return e
    const shape = byId.get(shapeId)
    if (!shape || shape.isDeleted) { changed = true; return touch(e, { isDeleted: true }) }
    const [cx, cy] = [shape.x + shape.width / 2, shape.y + shape.height / 2]
    const [ax, ay] = (data(e).at as [number, number] | undefined) ?? [cx, cy]
    if (Math.abs(cx - ax) < 0.5 && Math.abs(cy - ay) < 0.5 && e.frameId === shape.frameId) return e
    changed = true
    return stamp(touch(e as ExcalidrawTextElement, { x: e.x + cx - ax, y: e.y + cy - ay, frameId: shape.frameId }), shape)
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
