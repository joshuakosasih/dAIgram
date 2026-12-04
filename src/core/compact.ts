// Bookkeeping the server adds to every element; an agent reading a reply does not need it, and on a large batch it is most of the text.
const BOOKKEEPING = ['createdAt', 'updatedAt', 'version', 'syncedAt', 'source', 'syncTimestamp', 'seed', 'versionNonce', 'updated'];

export function compactElement<T extends object>(element: T): Partial<T> {
  const copy = { ...element } as Record<string, unknown>;
  for (const key of BOOKKEEPING) delete copy[key];
  return copy as Partial<T>;
}

export interface PageOptions { limit?: number; offset?: number; fields?: readonly string[] }

// Without limit, offset or fields the list is returned as it is; with them, a page that says how many there are in all.
export function pageOf<T extends object>(list: readonly T[], { limit, offset, fields }: PageOptions): T[] | { total: number; offset: number; count: number; elements: Partial<T>[] } {
  if (limit === undefined && offset === undefined && !fields) return [...list];
  const start = offset ?? 0;
  const page = list.slice(start, limit === undefined ? undefined : start + limit);
  const elements = fields
    ? page.map(item => Object.fromEntries(['id', ...fields].filter(key => key in item).map(key => [key, (item as Record<string, unknown>)[key]])) as Partial<T>)
    : page;
  return { total: list.length, offset: start, count: elements.length, elements };
}
