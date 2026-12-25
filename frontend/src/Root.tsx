import { useEffect, useState } from 'react'
import App from './App'
import { canvasBaseOf, canvasIdOf, fetchReadOnly } from './utils/canvasPath'
import { takeElementLink } from './utils/elementLink'
import { fetchHost } from './utils/navLinks'
import { TOUCH_QUERY } from './utils/useMediaQuery'
import type { Host } from './utils/navLinks'

// The link opened with the page belongs to that page's canvas, so any switch drops it.
let elementLink = takeElementLink()
const takeLink = (): string | null => {
  const link = elementLink
  elementLink = null
  return link
}

// Switching canvases swaps the page's address and gives App a new key. Everything of the old canvas (scene, socket, timers,
// pending sync) is torn down with its instance, so nothing of it can be written to the new one.
export default function Root(): JSX.Element | null {
  const [canvasId, setCanvasId] = useState(() => canvasIdOf(window.location.pathname))
  const [host, setHost] = useState<Host | null>(null)
  // Held in Root so it survives a switch of canvas. On a touch device the canvas starts locked, in either orientation:
  // viewing, commenting and chatting are what a phone is for, and a stray touch must not move a shape.
  const [locked, setLocked] = useState(() => window.matchMedia(TOUCH_QUERY).matches)

  useEffect(() => { void fetchHost().then(setHost) }, [])
  useEffect(() => {
    if (!host?.icon) return
    const link = document.createElement('link')
    link.rel = 'icon'
    link.href = host.icon
    document.head.append(link)
    return () => link.remove()
  }, [host])
  // Appended to the head, so it comes after the app's own rules and wins at equal weight.
  useEffect(() => {
    if (!host?.stylesheet) return
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = host.stylesheet
    document.head.append(link)
    document.documentElement.classList.add('host-styled')
    return () => { link.remove(); document.documentElement.classList.remove('host-styled') }
  }, [host])

  // Asked before the canvas is mounted, so a viewer never sees the editing controls or makes a request that is refused.
  const [mode, setMode] = useState<{ canvasId: string; readOnly: boolean } | null>(null)
  useEffect(() => {
    let current = true
    void fetchReadOnly(canvasId).then((readOnly) => { if (current) setMode({ canvasId, readOnly }) })
    return () => { current = false }
  }, [canvasId])

  useEffect(() => {
    const onPopState = (): void => {
      elementLink = null
      setCanvasId(canvasIdOf(window.location.pathname))
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const onSwitch = (id: string, frameId?: string): void => {
    if (id === canvasId) return
    elementLink = null
    window.history.pushState(null, '', `${canvasBaseOf(id)}${frameId ? `#frame=${encodeURIComponent(frameId)}` : ''}`)
    setCanvasId(id)
  }

  if (mode?.canvasId !== canvasId) return null

  return <App key={canvasId} canvasId={canvasId} readOnly={mode.readOnly} host={host} locked={locked} onLockedChange={setLocked} takeElementLink={takeLink} onSwitch={onSwitch} />
}
