import { canonicalJson, inOrder, isPageMade, outranks, revisionOf, unchangedSince } from '../../../src/core/scene-merge'
import type { MergeElement, SceneChanges } from '../../../src/core/scene-merge'

type Element = MergeElement & Record<string, any>

/** What the server holds of an element, as far as this tab knows. */
interface Held {
  /** The page's own element when the two last agreed; another one now is an unsaved edit. */
  sig: string
  /** The stored revision: none if the server has no such element, '' if it took a save whose revision is not yet heard. */
  rev?: string
  /** The stored form is one only the page can expand; rewritten along with the next save. */
  normalize?: boolean
}

export interface Remote {
  elements: readonly Element[]
  deletedIds: readonly string[]
  order?: readonly string[]
}

/** One save on its way. */
export interface Sent {
  upserts: Map<string, string>
  deletes: Set<string>
  order: string[]
}

const sigOf = (e: Element): string => `${e.version}:${e.versionNonce}`

const NOT_CONTENT = new Set(['version', 'versionNonce', 'updated', 'createdAt', 'updatedAt', 'syncedAt', 'source', 'syncTimestamp', 'normalized'])
const sameContent = (a: Element, b: Element): boolean => canonicalJson(a, NOT_CONTENT) === canonicalJson(b, NOT_CONTENT)

const boundIds = (e: Element): string => ((e.boundElements ?? []) as { id: string }[]).map((b) => b.id).sort().join()
// Written through the API and never saved by a page, or holding shorthand the page turns into elements of their own.
const needsPage = (stored: Element, shown: Element): boolean =>
  stored.seed === undefined || !!stored.label || !!stored.start || !!stored.end || boundIds(stored) !== boundIds(shown)

/** The scene with the deleted elements of `all` put back where they were, so that undo restores the stacking order. */
export function withDeleted<T extends Element>(scene: readonly T[], all: readonly T[]): T[] {
  const shown = new Set(scene.map((e) => e.id))
  const after = new Map<string | undefined, T[]>()
  let anchor: string | undefined
  for (const e of all) {
    if (shown.has(e.id)) anchor = e.id
    else if (e.isDeleted) after.set(anchor, [...(after.get(anchor) ?? []), e])
  }
  return [...(after.get(undefined) ?? []), ...scene.flatMap((e) => [e, ...(after.get(e.id) ?? [])])]
}

export class SceneLedger {
  /** The canvas's epoch as of the last news merged. */
  epoch: number | undefined
  private held = new Map<string, Held>()
  private order: string[] = []
  // Labels of shapes this tab has deleted and the server has not yet: wanted again if a shape comes back.
  private aside = new Map<string, Element>()

  reset(): void {
    this.held.clear()
    this.order = []
    this.aside.clear()
  }

  private edited(e: Element): boolean {
    return this.held.get(e.id)?.sig !== sigOf(e)
  }

  private reordered(live: readonly Element[]): boolean {
    const now = live.map((e) => e.id)
    const present = new Set(now)
    const known = new Set(this.order)
    return [...this.order.filter((id) => present.has(id)), ...now.filter((id) => !known.has(id))].join() !== now.join()
  }

  /** What this tab has to tell the server; null when that is nothing and `always` is not set. */
  changes(live: readonly Element[], always = false): SceneChanges<Element> | null {
    const present = new Set(live.map((e) => e.id))
    const upserts: SceneChanges<Element>['upserts'] = live.filter((e) => this.edited(e)).map((element) => ({ element, base: this.held.get(element.id)?.rev || undefined }))
    const deletes = [...this.held].flatMap(([id, h]) => (h.rev !== undefined && !present.has(id) ? [{ id, base: h.rev }] : []))
    const reordered = this.reordered(live)
    if (!always && upserts.length === 0 && deletes.length === 0 && !reordered) return null
    for (const element of live) {
      const held = this.held.get(element.id)
      if (!held?.normalize || this.edited(element)) continue
      upserts.push({ element, base: held.rev || undefined, normalize: true })
    }
    // A label the page made sits beside its shape; the server, told nothing, would put it on top.
    const known = new Set(this.order)
    const unplaced = upserts.some((u) => !u.base && known.has(u.element.id))
    return { upserts, deletes, epoch: this.epoch, ...(reordered || unplaced ? { order: live.map((e) => e.id) } : {}) }
  }

  sending(changes: SceneChanges<Element>, live: readonly Element[]): Sent {
    return {
      upserts: new Map(changes.upserts.map(({ element }) => [element.id, sigOf(element)])),
      deletes: new Set(changes.deletes.map((d) => d.id)),
      order: live.map((e) => e.id)
    }
  }

  /** The server has applied a save; its answer is merged next, with `own` set. */
  acknowledge(sent: Sent): void {
    for (const [id, sig] of sent.upserts) this.held.set(id, { sig, rev: '' })
    for (const id of sent.deletes) this.held.delete(id)
    this.order = sent.order
  }

  /** The page is about to lay out its own scene again: call the result once it has, and what was saved still is. */
  relaying(live: readonly Element[]): (shown: readonly Element[]) => void {
    const saved = new Map(live.filter((e) => !this.edited(e)).map((e) => [e.id, e]))
    const orderSaved = !this.reordered(live)
    return (shown) => {
      for (const element of shown) {
        const before = saved.get(element.id)
        const known = this.held.get(element.id)
        if (before && known) this.held.set(element.id, { ...known, sig: sigOf(element), normalize: known.normalize || !sameContent(before, element) })
      }
      if (orderSaved) this.order = shown.map((e) => e.id)
    }
  }

  /** The whole stored scene: what this tab knew of and it lacks has been deleted. */
  wholeScene(elements: readonly Element[]): Remote {
    const present = new Set(elements.map((e) => e.id))
    const deletedIds = [...this.held].flatMap(([id, h]) => (h.rev !== undefined && !present.has(id) ? [id] : []))
    deletedIds.push(...[...this.aside.keys()].filter((id) => !present.has(id)))
    return { elements, deletedIds, order: elements.map((e) => e.id) }
  }

  /**
   * Merges the server's news into the page's scene, keeping unsaved edits. `prepare` turns the merged elements into
   * what Excalidraw shows. `scene` is null when the page need not change; `commit` records the outcome once it shows it.
   */
  merge(
    all: readonly Element[],
    remote: Remote,
    { own = false, sent, prepare }: { own?: boolean; sent?: Sent; prepare: (elements: Element[]) => Element[] }
  ): { scene: Element[] | null; commit: (shown: readonly Element[]) => void } {
    const live = all.filter((e) => !e.isDeleted)
    const mine = new Map(live.map((e) => [e.id, e]))
    const merged = new Map(mine)
    const held = new Map(this.held)
    const unsaved = new Set(live.filter((e) => this.edited(e)).map((e) => e.id))
    const orderUnsaved = this.reordered(live)
    const taken = new Map<string, Element>()
    let changed = false

    const gone = new Set(remote.deletedIds)
    if (new Set(remote.elements.map((e) => e.id)).size !== remote.elements.length) throw new Error('Scene contains a duplicate element ID')
    const aside = new Map(this.aside)
    const offered = new Set([...remote.elements.map((e) => e.id), ...gone])
    // Shapes before labels, so that a label knows whether its shape is back.
    const news = [...remote.elements, ...[...aside.values()].filter((e) => !offered.has(e.id))]
      .sort((a, b) => Number(!!a.containerId) - Number(!!b.containerId))
    for (const stored of news) {
      aside.delete(stored.id)
      if (stored.isDeleted) { gone.add(stored.id); continue }
      const known = held.get(stored.id)
      const rev = revisionOf(stored)
      if (known?.rev === rev) continue
      const local = mine.get(stored.id)
      // Another page's label for a shape this one has deleted, which the server is about to hear of.
      if (!local && stored.containerId && !merged.has(stored.containerId) && this.held.get(stored.containerId)?.rev !== undefined && isPageMade(stored)) {
        aside.set(stored.id, stored)
        continue
      }
      const next = { ...local, ...stored }
      const pending = local ? unsaved.has(stored.id) : known?.rev !== undefined
      const rewritten = !!known?.rev && unchangedSince(stored, known.rev)
      if (pending && (own || rewritten || (local && outranks(local, stored) && !sameContent(local, next)))) {
        held.set(stored.id, { sig: '', rev })
        continue
      }
      // Numbered by the server past this page's count: taken too, or the page would lose its next disagreement.
      if (!local || !sameContent(local, next) || (stored.version ?? 0) > (local.version ?? 0)) changed = true
      merged.set(stored.id, next)
      taken.set(stored.id, stored)
      sent?.upserts.delete(stored.id)
      sent?.deletes.delete(stored.id)
    }

    const remove = (id: string): void => {
      if (merged.delete(id)) changed = true
      held.delete(id)
    }
    for (const id of gone) {
      aside.delete(id)
      // An edit this tab has not saved beats the deletion: the element is saved again as a new one.
      if (unsaved.has(id)) { held.delete(id); continue }
      remove(id)
      // A label the page made itself goes with its shape.
      for (const e of live) if (e.containerId === id && !unsaved.has(e.id) && !held.get(e.id)?.rev) remove(e.id)
    }

    let next = [...merged.values()]
    if (remote.order && !orderUnsaved) {
      // Labels the server does not have yet stay with their shapes.
      const stored = new Set(remote.order)
      const labels = next.filter((e) => !stored.has(e.id) && e.containerId && !held.get(e.id)?.rev && !unsaved.has(e.id))
      const order = remote.order.flatMap((id) => [id, ...labels.filter((e) => e.containerId === id).map((e) => e.id)])
      const sorted = inOrder(next, (e) => e.id, order)
      changed ||= sorted.some((e, i) => e !== next[i])
      next = sorted
    }

    const commit = (shown: readonly Element[]): void => {
      for (const element of shown) {
        const sig = sigOf(element)
        const stored = taken.get(element.id)
        if (stored) held.set(element.id, { sig, rev: revisionOf(stored), normalize: needsPage(stored, element) })
        else if (!mine.has(element.id)) held.set(element.id, { sig, normalize: true })
        else if (!unsaved.has(element.id)) {
          const known = held.get(element.id)
          if (known) held.set(element.id, { ...known, sig, normalize: known.normalize || !sameContent(mine.get(element.id)!, element) })
        }
      }
      this.held = held
      this.aside = aside
      if (!orderUnsaved) this.order = shown.map((e) => e.id)
    }
    if (!changed) return { scene: null, commit }

    const frames = new Set(next.filter((e) => e.type === 'frame').map((e) => e.id))
    const prepared = prepare(next.map((e) => (e.frameId && !frames.has(e.frameId) ? { ...e, frameId: null } : e)))
    const scene = prepared.map((element) => {
      const local = mine.get(element.id)
      if (local && sameContent(local, element) && (taken.get(element.id)?.version ?? 0) <= (local.version ?? 0)) return local
      // Excalidraw's converter numbers from the start again, which would lose this element its next disagreement.
      const source = taken.get(element.id) ?? local
      if (!source) return element
      const nonce = source.versionNonce === undefined || source.versionNonce === local?.versionNonce
        ? Math.floor(Math.random() * 2 ** 31)
        : source.versionNonce
      return { ...element, version: source.version ?? element.version, versionNonce: nonce }
    })
    return { scene: withDeleted(scene, all), commit }
  }
}
