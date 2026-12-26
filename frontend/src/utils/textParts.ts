import { convertToExcalidrawElements } from '@excalidraw/excalidraw'
import { shapeShift, SUBTEXT_GAP } from './shapeLabels'
import { touch } from './touch'
import type { ExcalidrawElement, ExcalidrawLinearElement, ExcalidrawTextElement } from '@excalidraw/excalidraw/element/types'
import { descriptionOf } from './description'

// A subtext is a text that follows its shape; a text background is a box the text is the label of.

const SUBTEXT_SIZE = 14
const SUBTEXT_COLOUR = '#868e96'
const SHAPE_PAD = 8
// The box only has to clear the text. It is not the text's container, which would keep 5 px clear round it.
const PAD_X = 3
const PAD_Y = 0

const newId = (): string => Math.random().toString(36).slice(2, 12)
const data = (e: ExcalidrawElement): Record<string, unknown> => (e.customData ?? {}) as Record<string, unknown>

export const subtextOf = (elements: readonly ExcalidrawElement[], shapeId: string): ExcalidrawTextElement | undefined =>
  elements.find((e): e is ExcalidrawTextElement => e.type === 'text' && !e.isDeleted && data(e).subtextOf === shapeId)

/** The box behind this text. */
const backgroundOf = (elements: readonly ExcalidrawElement[], text: ExcalidrawElement): ExcalidrawElement | undefined =>
  elements.find((e) => e.type === 'rectangle' && !e.isDeleted && data(e).textBackgroundOf === text.id)

const subtextElement = (id: string | undefined, text: string, shape: ExcalidrawElement): ExcalidrawTextElement => {
  const [made] = convertToExcalidrawElements([{
    type: 'text', ...(id ? { id } : {}), x: 0, y: 0, text, fontSize: SUBTEXT_SIZE, textAlign: 'center', strokeColor: SUBTEXT_COLOUR, frameId: shape.frameId, customData: { subtextOf: shape.id }
  }] as Parameters<typeof convertToExcalidrawElements>[0], { regenerateIds: false })
  return made as ExcalidrawTextElement
}

const middle = (e: ExcalidrawElement): [number, number] => [e.x + e.width / 2, e.y + e.height / 2]

/** The subtext a shape says is its own; the subtext says which shape it is under, so a copy of both can be told from the original. */
const claimOf = (shape: ExcalidrawElement): string | undefined => (typeof data(shape).subtext === 'string' ? (data(shape).subtext as string) : undefined)
// `grew` is how much the box grew for the subtext alone; it is given back with the subtext, so it goes only when the claim does.
const withClaim = <T extends ExcalidrawElement>(shape: T, subId: string | undefined, grew?: number): T => {
  const { subtext: _claimed, subtextGrew, ...rest } = data(shape)
  const kept = grew ?? subtextGrew
  return touch(shape, { customData: subId ? { ...rest, subtext: subId, ...(kept === undefined ? {} : { subtextGrew: kept }) } : rest } as Partial<T>)
}

/** Whether this is a drawn piece that stretches with its shape; a person's figure keeps its size. */
const stretches = (piece: ExcalidrawElement, shape: ExcalidrawElement): boolean =>
  (data(shape).intent as { kind?: string } | undefined)?.kind !== 'person' && piece.groupIds.includes(`${shape.id}:shape`) && !(piece.type === 'text' && piece.containerId === shape.id)

// Under a bottom-aligned label the subtext keeps its place against the shape's bottom edge, where the label is, not its middle.
const anchor = (shape: ExcalidrawElement, sub: ExcalidrawElement): [number, number] =>
  data(sub).fromBottom ? [shape.x + shape.width / 2, shape.y + shape.height] : middle(shape)

/** What a subtext remembers of its shape, to follow it: where the shape's anchor was, and where its own middle was against that. */
const stamp = (sub: ExcalidrawTextElement, shape: ExcalidrawElement): ExcalidrawTextElement => {
  const [cx, cy] = anchor(shape, sub)
  const [sx, sy] = middle(sub)
  return { ...sub, customData: { ...(sub.customData ?? {}), subtextOf: shape.id, at: [cx, cy], off: [sx - cx, sy - cy] } }
}

// A drawn piece of a shape (src/core/shapes.ts) keeps its place in a box that grew: outlines stretch, and so
// does the end of a queue; a lid or a head keeps its size. The sums are in the box's own frame, as the shape may be turned.
function stretched(piece: ExcalidrawElement, from: ExcalidrawElement, to: ExcalidrawElement): ExcalidrawElement {
  const k = to.height / from.height
  const line = piece.type === 'line' ? (piece as ExcalidrawLinearElement) : undefined
  // A line's x and y are its first point, not its corner.
  const [minX, minY] = line ? [0, 1].map((axis) => Math.min(...line.points.map((p) => p[axis]!))) : [0, 0]
  const height = line || piece.height >= from.height - 1 ? piece.height * k : piece.height
  const [bx, by] = [to.x + to.width / 2, to.y + to.height / 2]
  const [ax, ay] = [from.x + from.width / 2, from.y + from.height / 2]
  const [ox, oy] = [piece.x + minX! + piece.width / 2 - ax, piece.y + minY! + piece.height / 2 - ay]
  const [sin, cos] = [Math.sin(from.angle), Math.cos(from.angle)]
  const [dx, dy] = [ox * cos + oy * sin, oy * cos - ox * sin]
  const down = (dy - piece.height / 2) * k + height / 2
  const x = bx + dx * cos - down * sin - piece.width / 2 - minX!
  const y = by + dx * sin + down * cos - height / 2 - minY! * (line ? k : 1)
  const points = line && { points: line.points.map(([px, py]) => [px, py * k]) }
  return touch(piece, { x, y, height, ...points } as unknown as Partial<ExcalidrawElement>)
}

/** The scene with a subtext under the label of the shape: the shape grows if it has no room for it. */
export function withSubtextAdded(elements: readonly ExcalidrawElement[], shape: ExcalidrawElement, text: string): { scene: ExcalidrawElement[]; added: string } {
  const label = elements.find((e): e is ExcalidrawTextElement => e.type === 'text' && !e.isDeleted && e.containerId === shape.id)
  const sub = subtextElement(undefined, text, shape)
  const shift = shapeShift(shape)
  const cx = shape.x + shape.width / 2 + shift.x
  // A label in the middle (below a database's lid) stays there and the box grows about it; under a label aligned to the top or
  // bottom the box grows downward, and a bottom one (a person's) keeps its place above the subtext.
  const aligned = label && label.verticalAlign !== 'middle'
  // Under a bottom-aligned label the box grows for the subtext alone.
  const below = label?.verticalAlign === 'bottom'
  const middleY = shape.y + shape.height / 2 + shift.y
  const labelBottom = aligned ? label.y + label.height : label ? middleY + label.height / 2 : middleY - sub.height / 2 - SUBTEXT_GAP
  const top = labelBottom + SUBTEXT_GAP
  const short = top + sub.height + SHAPE_PAD - (shape.y + shape.height)
  const grow = below ? sub.height + SUBTEXT_GAP : Math.max(0, aligned ? short : short * 2)
  const height = shape.height + grow
  const grown = withClaim(touch(shape, { y: aligned ? shape.y : shape.y - grow / 2, height }), sub.id, below ? grow : undefined)
  const scene = elements.map((e) => {
    if (e.id === shape.id) return grown
    if (grow && stretches(e, shape)) return stretched(e, shape, grown)
    if (label && !aligned && e.id === label.id) return touch(e, { y: middleY - label.height / 2 })
    return e
  })
  const placed = stamp(touch(sub, { x: cx - sub.width / 2, y: top, ...(below ? { customData: { ...data(sub), fromBottom: true } } : {}) }), grown)
  // Right after its shape, so it is drawn on top of it.
  const at = scene.findIndex((e) => e.id === shape.id)
  return { scene: [...scene.slice(0, at + 1), placed, ...scene.slice(at + 1)], added: sub.id }
}

/** The scene with the subtext of the shape set to `text`: added, changed (it keeps its middle), or removed when `text` is empty. */
export function withSubtext(elements: readonly ExcalidrawElement[], shape: ExcalidrawElement, text: string): { scene: ExcalidrawElement[]; added?: string } {
  const current = subtextOf(elements, shape.id)
  if (!text.trim()) {
    if (!current) return { scene: [...elements] }
    const shrunk = touch(shape, { height: shape.height - Number(data(shape).subtextGrew ?? 0) })
    return { scene: elements.map((e) => {
      if (e.id === current.id) return touch(e, { isDeleted: true })
      if (e.id === shape.id) return withClaim(shrunk, undefined)
      return shrunk.height !== shape.height && stretches(e, shape) ? stretched(e, shape, shrunk) : e
    }) }
  }
  if (!current) return withSubtextAdded(elements, shape, text.trim())
  if (current.text === text.trim()) return { scene: [...elements] }
  const made = subtextElement(current.id, text.trim(), shape)
  const [mx, my] = middle(current)
  const changed = { ...current, text: made.text, originalText: made.originalText, width: made.width, height: made.height, x: mx - made.width / 2, y: my - made.height / 2 }
  return { scene: elements.map((e) => (e.id === current.id ? touch(current, changed) : e)) }
}

const near = (a: readonly number[], b: readonly number[]): boolean => Math.abs(a[0]! - b[0]!) < 0.5 && Math.abs(a[1]! - b[1]!) < 0.5

/**
 * The scene with each subtext where its shape has taken it, gone with a shape that is gone and back with it on an undo; null when none
 * needed it. A subtext keeps where its shape's middle was and where its own was against it: a moved shape carries it along, one the
 * user moved stays put, one moved with its shape is not moved twice. A shape names its subtext, so a copy made by a duplicate of both
 * goes to the copy of the shape, and one that has no shape of its own to go to is left as a text.
 */
export function withSubtextsFollowing(elements: readonly ExcalidrawElement[]): ExcalidrawElement[] | null {
  const byId = new Map(elements.map((e) => [e.id, e]))
  const shapeOf = (e: ExcalidrawElement): ExcalidrawElement | undefined => {
    const shape = e.type === 'text' && typeof data(e).subtextOf === 'string' ? byId.get(data(e).subtextOf as string) : undefined
    return shape && !shape.isDeleted ? shape : undefined
  }
  const subs = elements.filter((e) => !e.isDeleted && shapeOf(e))
  // The subtext each shape keeps: the one it names, else (before it names one) the nearest.
  const keeps = new Map<string, ExcalidrawElement>()
  for (const t of subs) if (claimOf(shapeOf(t)!) === t.id) keeps.set(shapeOf(t)!.id, t)
  const distance = (t: ExcalidrawElement): number => {
    const [[px, py], [qx, qy]] = [middle(shapeOf(t)!), middle(t)]
    return Math.hypot(qx - px, qy - py)
  }
  for (const t of subs) {
    const shape = shapeOf(t)!
    const kept = keeps.get(shape.id)
    if (claimOf(shape) === undefined && (!kept || distance(t) < distance(kept))) keeps.set(shape.id, t)
  }
  // A subtext its shape does not keep is a copy: it goes to the copy of that shape, when that has none.
  const goes = new Map<string, ExcalidrawElement>()
  for (const t of subs) {
    const shape = shapeOf(t)!
    if (keeps.get(shape.id) === t) continue
    const copy = elements.find((q) => !q.isDeleted && q.id !== shape.id && claimOf(q) === claimOf(shape) && !keeps.has(q.id) && ![...goes.values()].includes(q))
    if (copy) { goes.set(t.id, copy); keeps.set(copy.id, t) }
  }
  const claims = new Map([...keeps].filter(([shapeId, t]) => claimOf(byId.get(shapeId)!) !== t.id).map(([shapeId, t]) => [shapeId, t.id]))
  let changed = claims.size > 0
  const next = elements.map((e) => {
    if (claims.has(e.id)) return withClaim(e, claims.get(e.id))
    const shapeId = e.type === 'text' ? data(e).subtextOf : undefined
    if (typeof shapeId !== 'string') return e
    const shape = byId.get(shapeId)
    if (e.isDeleted) {
      if (data(e).gone !== true || !shape || shape.isDeleted) return e
      changed = true
      const { gone: _gone, ...kept } = data(e)
      return stamp(touch(e as ExcalidrawTextElement, { isDeleted: false, customData: kept }), shape)
    }
    if (!shape || shape.isDeleted) { changed = true; return touch(e, { isDeleted: true, customData: { ...data(e), gone: true } }) }
    const home = goes.get(e.id) ?? (keeps.get(shape.id) === e ? shape : undefined)
    if (!home) {
      changed = true
      const { subtextOf: _of, at: _at, off: _off, ...kept } = data(e)
      return touch(e, { customData: kept })
    }
    const [cx, cy] = anchor(home, e)
    const [sx, sy] = middle(e)
    const [at, off] = [data(e).at as [number, number] | undefined, data(e).off as [number, number] | undefined]
    // The shape has moved and the subtext did not go with it: put it back at its place against the shape.
    const left = !!at && !!off && !near([cx, cy], at) && !near([sx - cx, sy - cy], off)
    const patch = { frameId: home.frameId, ...(left ? { x: e.x + cx + off![0] - sx, y: e.y + cy + off![1] - sy } : {}) }
    const stamped = stamp(touch(e as ExcalidrawTextElement, patch), home)
    const now = stamped.customData as { at: [number, number]; off: [number, number] }
    if (!left && at && off && near(at, now.at) && near(off, now.off) && e.frameId === home.frameId && data(e).subtextOf === home.id) return e
    changed = true
    return stamped
  })
  return changed ? next : null
}

const namesBackground = (text: ExcalidrawElement): boolean => typeof data(text).textBackground === 'string'


const boxRect = (text: ExcalidrawElement) => ({ x: text.x - PAD_X, y: text.y - PAD_Y, width: text.width + 2 * PAD_X, height: text.height + 2 * PAD_Y })

const boxFor = (text: ExcalidrawTextElement, fill: string): ExcalidrawElement => {
  const [made] = convertToExcalidrawElements([{
    type: 'rectangle', ...boxRect(text),
    backgroundColor: fill, fillStyle: 'solid', strokeColor: 'transparent', roughness: 0, roundness: { type: 3 }, groupIds: text.groupIds,
    frameId: text.frameId, locked: true, customData: { textBackgroundOf: text.id }
  }] as Parameters<typeof convertToExcalidrawElements>[0])
  return made!
}

/** The colour a text's background is filled with, if it has one. */
export const textBackgroundFill = (elements: readonly ExcalidrawElement[], text: ExcalidrawElement): string | undefined =>
  backgroundOf(elements, text)?.backgroundColor ?? (data(text).textBackground as string | undefined)

/**
 * The scene with a box behind the text filled with `fill`, or with that box taken away. The text
 * names its box in `customData.textBackground`, so a copy of the text gets a box of its own.
 */
export function withTextBackground(elements: readonly ExcalidrawElement[], text: ExcalidrawTextElement, on: boolean, fill: string): ExcalidrawElement[] {
  const box = backgroundOf(elements, text)
  if (!on) {
    const { textBackground: _off, ...rest } = data(text)
    return elements.map((e) => (e.id === box?.id ? touch(e, { isDeleted: true }) : e.id === text.id ? touch(e, { customData: rest, containerId: text.containerId === box?.id ? null : text.containerId }) : e))
  }
  if (box) return elements.map((e) => (e.id === box.id ? touch(e, { backgroundColor: fill }) : e.id === text.id ? touch(e, { customData: { ...data(text), textBackground: fill } }) : e))
  const at = elements.findIndex((e) => e.id === text.id)
  const named = touch(text, { customData: { ...data(text), textBackground: fill } })
  return [...elements.slice(0, at), boxFor(named, fill), named, ...elements.slice(at + 1)]
}

/**
 * The scene with each text background fitted to its text (which grows, moves and is edited), made for a text that names one and
 * has none (a copy), gone with a text that is gone and back with it on an undo, and behind it; null when none needed it. A box
 * that is a text's container (made before they were free) is left alone.
 */
export function withTextBackgroundsFollowing(elements: readonly ExcalidrawElement[]): ExcalidrawElement[] | null {
  const byId = new Map(elements.map((e) => [e.id, e]))
  const claimed = (e: ExcalidrawElement) => (e.type === 'rectangle' && typeof data(e).textBackgroundOf === 'string' ? (data(e).textBackgroundOf as string) : undefined)
  const textOf = (e: ExcalidrawElement) => { const id = claimed(e); return id ? (byId.get(id) as ExcalidrawTextElement | undefined) : undefined }
  const live = new Set<string>()
  let changed = false
  const fitted = elements.map((e) => {
    const text = textOf(e)
    if (!text || text.containerId === e.id) return e
    if (e.isDeleted) {
      if (data(e).gone !== true || text.isDeleted || live.has(text.id) || elements.some((o) => !o.isDeleted && claimed(o) === text.id)) return e
      changed = true
      const { gone: _gone, ...kept } = data(e)
      live.add(text.id)
      return touch(e, { isDeleted: false, customData: kept })
    }
    if (text.isDeleted) { changed = true; return touch(e, { isDeleted: true, customData: { ...data(e), gone: true } }) }
    // A box copied along with its text still names the original, which then has two.
    if (live.has(text.id)) { changed = true; return touch(e, { isDeleted: true }) }
    // The text no longer names a background (undone), so the box has nothing to back.
    if (!namesBackground(text)) { changed = true; return touch(e, { isDeleted: true }) }
    live.add(text.id)
    const box = { ...boxRect(text), frameId: text.frameId }
    if ([box.x - e.x, box.y - e.y, box.width - e.width, box.height - e.height].every((d) => Math.abs(d) < 0.5) && box.frameId === e.frameId) return e
    changed = true
    return touch(e, box)
  })
  const lacking = new Set(fitted.filter((e) => e.type === 'text' && !e.isDeleted && namesBackground(e) && !(e as ExcalidrawTextElement).containerId && !live.has(e.id)).map((e) => e.id))
  const position = new Map(fitted.map((e, i) => [e.id, i]))
  const belowText = new Set<string>()
  for (const e of fitted) {
    const text = textOf(e)
    if (!e.isDeleted && text && text.containerId !== e.id && position.get(e.id)! > position.get(text.id)!) belowText.add(e.id)
  }
  if (!lacking.size && !belowText.size) return changed ? fitted : null
  // Behind its text, wherever the text has been sent in the stack.
  const boxes = new Map(fitted.filter((e) => belowText.has(e.id)).map((e) => [claimed(e)!, e]))
  const scene: ExcalidrawElement[] = []
  for (const e of fitted) {
    if (belowText.has(e.id)) continue
    if (lacking.has(e.id)) scene.push(boxFor(e as ExcalidrawTextElement, data(e).textBackground as string))
    else if (boxes.has(e.id)) scene.push(boxes.get(e.id)!)
    scene.push(e)
  }
  return scene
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

/**
 * The element of a selected group that stands for all of it, as a table's outline or a participant's header: the one with a
 * description, or else with evidence, or else the one a diagram knows the whole thing by.
 */
export function groupTargetOf(elements: readonly ExcalidrawElement[], selected: Readonly<Record<string, boolean>>): ExcalidrawElement | undefined {
  const picked = elements.filter((e) => selected[e.id] && !e.isDeleted && !(e.type === 'text' && (e as ExcalidrawTextElement).containerId))
  const groups = picked[0]?.groupIds ?? []
  if (!groups.some((group) => picked.every((e) => e.groupIds.includes(group)))) return undefined
  const intent = (e: ExcalidrawElement) => data(e).intent as { id?: string; part?: string } | undefined
  const carriers = [picked.filter((e) => descriptionOf(e)), picked.filter((e) => data(e).evidence), picked.filter((e) => intent(e)?.id && !intent(e)?.part)]
    .find((found) => found.length)
  return carriers?.length === 1 ? carriers[0] : undefined
}
