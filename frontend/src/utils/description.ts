import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'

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
