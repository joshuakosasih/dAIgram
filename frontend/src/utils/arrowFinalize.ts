import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'

// Excalidraw keeps a click-click arrow in multi-point mode until Enter, Escape or a double-click. Enter after the
// second click ends it like a drag does (Shift keeps polyline mode). Send it synchronously: deferred, undo takes two steps.
export function installArrowAutoFinalize(api: ExcalidrawImperativeAPI): () => void {
  let secondClickArrowId: string | null = null

  const offDown = api.onPointerDown(() => {
    const { multiElement } = api.getAppState()
    // Start point plus the floating one: this pointer-down is the second click.
    secondClickArrowId = multiElement?.type === 'arrow' && multiElement.points.length === 2 ? multiElement.id : null
  })

  const offUp = api.onPointerUp((_tool, _state, event) => {
    const arrowId = secondClickArrowId
    secondClickArrowId = null
    // Not for touch (a tap has no hover, so the arrow would have zero length) nor when Excalidraw already
    // ended it (Escape held during the click, elbow arrows).
    if (!arrowId || event.shiftKey || event.pointerType === 'touch' || api.getAppState().multiElement?.id !== arrowId) return
    event.target?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })

  return () => {
    offDown()
    offUp()
  }
}
