import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'

export const touch = <T extends ExcalidrawElement>(element: T, patch: Partial<T>): T =>
  ({ ...element, ...patch, version: element.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) })
