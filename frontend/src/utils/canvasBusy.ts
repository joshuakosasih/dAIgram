import type { AppState } from '@excalidraw/excalidraw/types'

// Replacing the scene while Excalidraw still mutates its own elements (a drag, a line being drawn, text being edited) freezes the gesture.
export function isCanvasBusy(
  state: Pick<AppState, 'cursorButton' | 'newElement' | 'multiElement' | 'editingTextElement'> | undefined
): boolean {
  return !!state && (state.cursorButton === 'down' || !!state.newElement || !!state.multiElement || !!state.editingTextElement)
}
