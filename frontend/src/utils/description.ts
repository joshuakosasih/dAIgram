import type { ExcalidrawElement, ExcalidrawTextElement } from '@excalidraw/excalidraw/element/types'

/** As long as the server takes one. */
export const MAX_DESCRIPTION = 4000

const data = (e: ExcalidrawElement) => (e.customData ?? {}) as { description?: unknown; evidence?: unknown; intent?: { id?: string; part?: string; group?: string } }

export const descriptionOf = (element: ExcalidrawElement): string | undefined => {
  const found = data(element).description
  return typeof found === 'string' && found ? found : undefined
}

export function withDescription(element: ExcalidrawElement, description: string): Record<string, unknown> {
  const { description: _, ...rest } = element.customData ?? {}
  return description ? { ...rest, description } : rest
}

/** The element of a selected group that stands for all of it: a table's or a database's outline. */
export function groupDescribable(elements: readonly ExcalidrawElement[], selected: Readonly<Record<string, boolean>>): ExcalidrawElement | undefined {
  const picked = elements.filter((e) => selected[e.id] && !e.isDeleted && !(e.type === 'text' && (e as ExcalidrawTextElement).containerId))
  const groups = picked[0]?.groupIds ?? []
  if (!groups.some((group) => picked.every((e) => e.groupIds.includes(group)))) return undefined
  // What already has one, or else what a diagram knows the whole thing by.
  const described = picked.filter((e) => descriptionOf(e))
  const carriers = described.length ? described : picked.filter((e) => data(e).evidence || (data(e).intent?.id && !data(e).intent?.part))
  return carriers.length === 1 ? carriers[0] : undefined
}
