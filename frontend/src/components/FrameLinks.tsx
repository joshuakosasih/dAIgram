import { useCallback, useEffect, useState } from 'react'
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import { fetchFrameLinks } from '../utils/navLinks'
import type { FrameLink } from '../utils/navLinks'

interface Props {
  canvasId: string
  elements: readonly ExcalidrawElement[]
  toScreen: (point: { x: number; y: number }) => { x: number; y: number }
}

/** The host's buttons on frames, each opening the host's page for that frame. */
export function FrameLinks({ canvasId, elements, toScreen }: Props): JSX.Element {
  const [links, setLinks] = useState<FrameLink[]>([])
  const [open, setOpen] = useState<FrameLink | null>(null)
  const load = useCallback(() => { void fetchFrameLinks(canvasId).then(setLinks) }, [canvasId])
  useEffect(load, [load])
  // What the page changed may have changed what it offers.
  const close = (): void => { setOpen(null); load() }
  const frames = new Map(elements.filter((e) => e.type === 'frame' && !e.isDeleted).map((e) => [e.id, e]))

  return (
    <>
      <div className="comment-layer evidence-layer">
        {links.map((link) => {
          const frame = frames.get(link.frame)
          if (!frame) return null
          const at = toScreen({ x: frame.x + frame.width, y: frame.y })
          return (
            <button key={`${link.frame} ${link.href}`} className="frame-link" data-noted={link.note ? true : undefined} style={{ left: at.x, top: at.y }} onClick={() => setOpen(link)}>
              {link.label}{link.note && <span className="frame-link-note">{link.note}</span>}
            </button>
          )
        })}
      </div>
      {open && (
        <div className="dialog-backdrop" onClick={close}>
          <div className="dialog" role="dialog" aria-label={open.label} onClick={(event) => event.stopPropagation()}>
            <div className="dialog-head">
              <strong>{open.label}</strong>
              <button className="btn-secondary" onClick={close} aria-label="Close">×</button>
            </div>
            <iframe className="dialog-panel" title={open.label} src={`${open.href}${open.href.includes('?') ? '&' : '?'}canvas=${encodeURIComponent(canvasId)}&frame=${encodeURIComponent(open.frame)}&embed=1`} sandbox="allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox" />
          </div>
        </div>
      )}
    </>
  )
}
