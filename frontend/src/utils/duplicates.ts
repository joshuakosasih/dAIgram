import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import { listFrames, uniqueFrameName } from './frames'
import { linkedId } from './links'
import { touch } from './touch'

// Excalidraw does not say which element a copy was made from, so it is matched by what a copy keeps.
const signature = (e: ExcalidrawElement): string =>
  JSON.stringify([e.type, Math.round(e.width), Math.round(e.height), (e as { text?: string }).text, (e as { name?: string | null }).name, e.link, e.customData])

/**
 * The scene after a paste or a duplicate: links between the copied elements lead to the copies, not the originals, and a copied
 * frame gets a name of its own. A link to an element that was cut away follows it to the paste. `pasted` are the clipboard's
 * elements (none for a duplicate in place, whose originals are in `prev`). Nothing to change returns undefined.
 */
export function withCopiesRelinked(
  next: readonly ExcalidrawElement[],
  prev: readonly ExcalidrawElement[],
  pasted: readonly ExcalidrawElement[] | null,
  selected: Readonly<Record<string, unknown>>
): ExcalidrawElement[] | undefined {
  const before = new Set(prev.map((e) => e.id))
  const isSelected = (e: ExcalidrawElement): boolean => !!(selected[e.id] || (e.frameId && selected[e.frameId]))
  const originals = new Map<string, ExcalidrawElement[]>()
  for (const e of pasted ?? [...prev].sort((a, b) => Number(isSelected(b)) - Number(isSelected(a)))) {
    if (e.isDeleted) continue
    const key = signature(e)
    originals.set(key, [...(originals.get(key) ?? []), e])
  }
  const copyOf = new Map<string, string>()
  const copies = new Set<string>()
  for (const e of next) {
    if (before.has(e.id)) continue
    copies.add(e.id)
    const original = originals.get(signature(e))?.shift()
    if (original) copyOf.set(original.id, e.id)
  }
  if (copies.size === 0) return undefined

  const live = new Set(prev.filter((e) => !e.isDeleted).map((e) => e.id))
  const frames = listFrames(prev)
  let changed = false
  const result = next.map((e) => {
    const patch: { link?: string; name?: string } = {}
    // Only a link to this canvas: one to another canvas names an element there, even where an id here is the same.
    const target = linkedId(e.link)
    const copy = target ? copyOf.get(target) : undefined
    if (copy && (copies.has(e.id) || !live.has(target!))) patch.link = `?element=${encodeURIComponent(copy)}`
    if (copies.has(e.id) && e.type === 'frame' && e.name) {
      const name = uniqueFrameName(frames, e.name)
      frames.push({ ...e, name })
      if (name !== e.name) patch.name = name
    }
    if (patch.link === undefined && patch.name === undefined) return e
    changed = true
    // Excalidraw goes on to change the copies it made (it puts them in the frame pasted into), so they stay the same objects.
    return copies.has(e.id) ? Object.assign(e, patch) : touch(e, patch as Partial<ExcalidrawElement>)
  })
  return changed ? result : undefined
}
