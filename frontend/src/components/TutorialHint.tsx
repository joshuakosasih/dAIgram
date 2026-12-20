import { useEffect, useState } from 'react'
import { listCanvases } from '../utils/canvasesClient'

const DISMISSED = 'daigram.tutorialHint'

const wasDismissed = (): boolean => {
  try { return window.localStorage.getItem(DISMISSED) === '1' } catch { return false }
}

interface Props {
  onOpen: () => void
}

/** On an empty main canvas, a pointer to the tutorial canvas, until it is opened or dismissed. */
export function TutorialHint({ onOpen }: Props): JSX.Element | null {
  const [offered, setOffered] = useState(false)
  const [dismissed, setDismissed] = useState(wasDismissed)

  useEffect(() => {
    if (dismissed) return
    let current = true
    listCanvases().then((all) => { if (current) setOffered(all.some((c) => c.id === 'tutorial')) }, () => undefined)
    return () => { current = false }
  }, [dismissed])

  if (dismissed || !offered) return null
  const close = (): void => {
    try { window.localStorage.setItem(DISMISSED, '1') } catch { /* the hint comes back next time */ }
    setDismissed(true)
  }
  return (
    <div className="tutorial-hint" role="note" aria-label="Tutorial">
      <strong>New here?</strong>
      <span>The Tutorial canvas shows how everything works.</span>
      <button type="button" onClick={() => { close(); onOpen() }}>Open the tutorial</button>
      <button type="button" aria-label="Dismiss" onClick={close}>×</button>
    </div>
  )
}
