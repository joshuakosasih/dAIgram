import { flushSync } from 'react-dom'
import { CaptureUpdateAction } from '@excalidraw/excalidraw'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import type { View } from './links'

const DURATION_MS = 500

const ease = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)

const place = (api: ExcalidrawImperativeAPI, view: View): void =>
  api.updateScene({ appState: { scrollX: view.scrollX, scrollY: view.scrollY, zoom: { value: view.zoom as never } }, captureUpdate: CaptureUpdateAction.NEVER })

const current = (api: ExcalidrawImperativeAPI): View => {
  const { scrollX, scrollY, zoom } = api.getAppState()
  return { scrollX, scrollY, zoom: zoom.value }
}

/** The view the editor settles on after a scroll that is not animated, read without showing it. */
export function viewAfter(api: ExcalidrawImperativeAPI, scroll: () => void): View {
  const start = current(api)
  flushSync(scroll)
  const end = current(api)
  flushSync(() => place(api, start))
  return end
}

/**
 * Moves the view to another one in a smooth glide: the middle of the view travels in a straight line while the zoom changes evenly, so
 * a jump across the canvas reads as a movement. Returns what stops it; so does the user panning or zooming meanwhile, and `onEnd` says
 * the glide is over (arrived, or the user took the view), which stopping it from outside does not.
 */
export function glideTo(api: ExcalidrawImperativeAPI, to: View, onEnd: () => void): () => void {
  const from = current(api)
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { place(api, to); onEnd(); return () => undefined }
  const { width, height } = api.getAppState()
  const centre = (view: View): { x: number; y: number } => ({ x: -view.scrollX + width / (2 * view.zoom), y: -view.scrollY + height / (2 * view.zoom) })
  const [a, b] = [centre(from), centre(to)]
  const started = performance.now()
  let frame = 0
  let last = from
  const stop = (): void => {
    cancelAnimationFrame(frame)
    window.removeEventListener('wheel', taken, true)
    window.removeEventListener('pointerdown', taken, true)
  }
  const finish = (): void => { stop(); onEnd() }
  // The view alone is not enough: a step overwrites a scroll that is not applied yet. A Ctrl or Cmd press follows a link, which leaves from where this glide is heading.
  const taken = (event: WheelEvent | PointerEvent): void => {
    if (event.target instanceof HTMLCanvasElement && (event.type === 'wheel' || !(event.ctrlKey || event.metaKey))) finish()
  }
  window.addEventListener('wheel', taken, true)
  window.addEventListener('pointerdown', taken, true)
  const step = (now: number): void => {
    const shown = current(api)
    // Something else moved the view since the last step: the user, who now has it.
    if (Math.abs(shown.scrollX - last.scrollX) > 1 || Math.abs(shown.scrollY - last.scrollY) > 1 || Math.abs(shown.zoom - last.zoom) > 0.001) { finish(); return }
    const t = Math.min(1, (now - started) / DURATION_MS)
    const e = ease(t)
    const zoom = from.zoom * (to.zoom / from.zoom) ** e
    const [x, y] = [a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e]
    last = t === 1 ? to : { scrollX: width / (2 * zoom) - x, scrollY: height / (2 * zoom) - y, zoom }
    // Applied at once: a step that runs before the last one is applied would take it for the user's hand and stop the glide.
    flushSync(() => place(api, last))
    if (t < 1) frame = requestAnimationFrame(step)
    else finish()
  }
  frame = requestAnimationFrame(step)
  return stop
}
