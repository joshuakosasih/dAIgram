import { convertToExcalidrawElements } from '@excalidraw/excalidraw'
import type { ExcalidrawElement, ExcalidrawTextElement } from '@excalidraw/excalidraw/element/types'

// Two small kinds of text the editor does not have: a subtext under the label of a shape (smaller and muted, grouped with the shape,
// so it moves with it and is edited like any text), and a background behind a text (a filled box it is the label of, in the colour of
// the canvas, so what lies behind the text does not show through).

const SUBTEXT_SIZE = 14
const SUBTEXT_COLOUR = '#868e96'
const GAP = 4
const PAD = 8

const touch = <T extends ExcalidrawElement>(element: T, patch: Partial<T>): T =>
  ({ ...element, ...patch, version: element.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) })
const newId = (): string => Math.random().toString(36).slice(2, 12)
const data = (e: ExcalidrawElement): Record<string, unknown> => (e.customData ?? {}) as Record<string, unknown>

export const subtextOf = (elements: readonly ExcalidrawElement[], shapeId: string): ExcalidrawTextElement | undefined =>
  elements.find((e): e is ExcalidrawTextElement => e.type === 'text' && !e.isDeleted && data(e).subtextOf === shapeId)

/** The box this text is the label of, when that box is only its background. */
export const backgroundOf = (elements: readonly ExcalidrawElement[], text: ExcalidrawElement): ExcalidrawElement | undefined =>
  text.type === 'text' && (text as ExcalidrawTextElement).containerId
    ? elements.find((e) => e.id === (text as ExcalidrawTextElement).containerId && !e.isDeleted && data(e).textBackgroundOf === text.id)
    : undefined

/** The scene with a subtext under the label of the shape, in the shape's group: the shape grows if it has no room for it. */
export function withSubtextAdded(elements: readonly ExcalidrawElement[], shape: ExcalidrawElement, text: string): { scene: ExcalidrawElement[]; added: string } {
  const label = elements.find((e): e is ExcalidrawTextElement => e.type === 'text' && !e.isDeleted && e.containerId === shape.id)
  const group = `sub-${newId()}`
  const [made] = convertToExcalidrawElements([{
    type: 'text', x: 0, y: 0, text, fontSize: SUBTEXT_SIZE, textAlign: 'center', strokeColor: SUBTEXT_COLOUR,
    groupIds: [group, ...shape.groupIds], frameId: shape.frameId, customData: { subtextOf: shape.id }
  }] as Parameters<typeof convertToExcalidrawElements>[0])
  const sub = made as ExcalidrawTextElement
  const cx = shape.x + shape.width / 2
  // The label stays where it is, in the middle; the subtext goes under it.
  const labelBottom = label ? shape.y + shape.height / 2 + label.height / 2 : shape.y + shape.height / 2 - sub.height / 2 - GAP
  const top = labelBottom + GAP
  const room = shape.y + shape.height - PAD - (top + sub.height)
  const grow = room < 0 ? -room * 2 : 0
  const height = shape.height + grow
  const [shapeY, labelY] = [shape.y - grow / 2, label ? shape.y - grow / 2 + height / 2 - label.height / 2 : 0]
  const scene = elements.map((e) => {
    if (e.id === shape.id) return touch(e, { y: shapeY, height, groupIds: [group, ...e.groupIds] })
    if (label && e.id === label.id) return touch(e, { y: labelY, groupIds: [group, ...e.groupIds] })
    return e
  })
  const placed = touch(sub, { x: cx - sub.width / 2, y: (label ? labelY + label.height : labelBottom) + GAP })
  return { scene: [...scene, placed], added: sub.id }
}

export function withSubtextRemoved(elements: readonly ExcalidrawElement[], shape: ExcalidrawElement): ExcalidrawElement[] {
  const sub = subtextOf(elements, shape.id)
  if (!sub) return [...elements]
  const group = sub.groupIds[0]
  return elements.map((e) => {
    if (e.id === sub.id) return touch(e, { isDeleted: true })
    // Groups run from the innermost out, so the one made for the subtext is first. Only it goes: a shape that was in another group stays in it.
    if (group && (e.id === shape.id || (e.type === 'text' && (e as ExcalidrawTextElement).containerId === shape.id))) return touch(e, { groupIds: e.groupIds.filter((g) => g !== group) })
    return e
  })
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
    type: 'rectangle', x: text.x - PAD, y: text.y - PAD, width: text.width + 2 * PAD, height: text.height + 2 * PAD,
    backgroundColor: fill, fillStyle: 'solid', strokeColor: 'transparent', roughness: 0, roundness: { type: 3 }, groupIds: text.groupIds,
    frameId: text.frameId, customData: { textBackgroundOf: text.id }
  }] as Parameters<typeof convertToExcalidrawElements>[0])
  const container = touch(made!, { boundElements: [{ type: 'text', id: text.id }] })
  const at = elements.findIndex((e) => e.id === text.id)
  // The box is drawn first, so the text is on top of it.
  const scene = elements.map((e) => (e.id === text.id ? touch(e as ExcalidrawTextElement, { containerId: made!.id, textAlign: 'center', verticalAlign: 'middle' }) : e))
  return [...scene.slice(0, at), container, ...scene.slice(at)]
}

/**
 * The element the actions are for: the one selected, where a label counts for its box, a subtext for its shape when that is selected
 * too, and a text background for its text. Nothing when the selection is not one such thing.
 */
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
