// Shared by the server and the editor page, so it imports nothing.

export interface MergeElement {
  id: string;
  type: string;
  version?: number;
  versionNonce?: number;
  containerId?: string | null;
  frameId?: string | null;
}

export interface SceneChanges<T extends MergeElement = MergeElement> {
  /** `base` is the revision the change was made on; `normalize` marks a rewrite nobody asked for, which never wins. */
  upserts: { element: T; base?: string; normalize?: boolean }[];
  deletes: { id: string; base: string }[];
  /** Every element id in stacking order, when the order changed. */
  order?: string[];
}

// JSON with every object's keys in order, leaving out the keys named: durable storage does not keep their order.
export const canonicalJson = (value: unknown, without?: ReadonlySet<string>): string => JSON.stringify(value, (key, v) =>
  without?.has(key) ? undefined
    : v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, (v as Record<string, unknown>)[k]]))
    : v);

/** Names one state of a stored element: FNV-1a of its JSON, so no write path has to remember to stamp it. */
export function revisionOf(element: object): string {
  const json = canonicalJson(element);
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) hash = Math.imul(hash ^ json.charCodeAt(i), 0x01000193);
  return `${json.length}.${(hash >>> 0).toString(36)}`;
}

// Excalidraw's own rule for two edits of one element.
export const outranks = (a: MergeElement, b: MergeElement): boolean =>
  (a.version ?? 0) > (b.version ?? 0) || ((a.version ?? 0) === (b.version ?? 0) && (a.versionNonce ?? 0) < (b.versionNonce ?? 0));

export function inOrder<T>(items: readonly T[], idOf: (item: T) => string, order: readonly string[]): T[] {
  const rank = new Map(order.map((id, index) => [id, index]));
  // What the order does not name is newer than it, so it stays on top.
  return [...items].sort((a, b) => (rank.get(idOf(a)) ?? order.length) - (rank.get(idOf(b)) ?? order.length));
}

/**
 * Applies one editor's changes to the stored elements. Elements it does not name are left alone, a change made on the
 * stored revision is taken, two changes to one element are settled by version, and an edit beats a deletion.
 * `touched` are the ids whose stored state the editor has to be told, whether its change was taken or not.
 */
export function applySceneChanges<T extends MergeElement>(
  stored: ReadonlyMap<string, T>,
  changes: SceneChanges<T>,
): { elements: T[]; touched: string[] } {
  const next = new Map(stored);
  const touched = new Set<string>();

  const kept = new Set<string>();
  for (const { id, base } of changes.deletes) {
    touched.add(id);
    const current = next.get(id);
    if (current && revisionOf(current) !== base) kept.add(id);
  }
  for (const { id } of changes.deletes) {
    // A shape that stays keeps its label.
    const container = next.get(id)?.containerId;
    if (!kept.has(id) && !(container && kept.has(container))) next.delete(id);
  }

  const offered = new Set(changes.upserts.map(u => u.element.id));
  for (const { element, base, normalize } of changes.upserts) {
    const current = next.get(element.id);
    touched.add(element.id);
    if (current) {
      const unchanged = base !== undefined && revisionOf(current) === base;
      if (!unchanged && (normalize || !outranks(element, current))) continue;
    } else if (normalize && (base !== undefined || (element.containerId && !next.has(element.containerId) && !offered.has(element.containerId)))) {
      continue;
    }
    // Past the stored version even if the page's numbering fell behind it.
    const version = current ? Math.max(element.version ?? 1, (current.version ?? 0) + 1) : element.version ?? 1;
    next.set(element.id, { ...element, version });
  }

  for (const element of next.values()) {
    const frame = element.frameId;
    if (frame && !next.has(frame) && stored.has(frame)) {
      next.set(element.id, { ...element, frameId: null, version: (element.version ?? 0) + 1 });
      touched.add(element.id);
    }
  }

  const elements = [...next.values()];
  return { elements: changes.order ? inOrder(elements, e => e.id, changes.order) : elements, touched: [...touched] };
}
