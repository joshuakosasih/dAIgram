/** The part of the canvas the editor's toolbar floats over, or nothing while it is not shown (a locked or loading canvas).
 *  The half-height check skips the phone's footer, which also has class App-toolbar. */
export function toolbarBox(): { top: number; bottom: number; left: number; right: number } | null {
  const canvas = document.querySelector('.excalidraw canvas.interactive')?.getBoundingClientRect()
  const bar = document.querySelector('.excalidraw .App-toolbar')?.getBoundingClientRect()
  if (!canvas || !bar || !bar.height || bar.top - canvas.top > canvas.height / 2) return null
  return { top: bar.top - canvas.top, bottom: bar.bottom - canvas.top, left: bar.left - canvas.left, right: bar.right - canvas.left }
}

/** For scrollToContent, so that what is fitted to the view lands under the toolbar rather than behind it. */
export const toolbarOffsets = (): { top: number } => ({ top: toolbarBox()?.bottom ?? 0 })
