import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { evidenceReference, evidenceUrl, sourceTarget } from '../utils/evidence'
import type { EvidenceInfo } from '../utils/evidence'

interface Props {
  evidence: EvidenceInfo
  /** The host's address for sources, if it has one. */
  sourceTemplate: string | null
  /** Where the badge is, in the canvas layer. */
  at: { x: number; y: number }
  onClose: () => void
}

/** Where a node or an arrow came from. It only shows: the source opens from its button. */
export function EvidenceCard({ evidence, sourceTemplate, at, onClose }: Props): JSX.Element {
  const [copied, setCopied] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState({ left: at.x, top: at.y + 14 })

  // Kept within the canvas: a badge near an edge would put half the card out of reach.
  useLayoutEffect(() => {
    const own = card.current
    const room = own?.offsetParent
    if (!own || !room) return
    const left = Math.max(8, Math.min(at.x - own.offsetWidth / 2, room.clientWidth - own.offsetWidth - 8))
    const below = at.y + 14
    const top = Math.max(8, below + own.offsetHeight > room.clientHeight - 8 ? at.y - 14 - own.offsetHeight : below)
    if (left !== place.left || top !== place.top) setPlace({ left, top })
  })

  useEffect(() => {
    const press = (event: PointerEvent): void => {
      const target = event.target as Element
      if (!card.current?.contains(target) && !target.closest?.('.evidence-badge')) onClose()
    }
    const key = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose() }
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [onClose])

  const reference = evidenceReference(evidence)
  const sourceUrl = evidenceUrl(sourceTemplate, evidence)
  return (
    <div ref={card} className="element-evidence evidence-card" role="dialog" aria-label="Evidence" style={place}>
      <div className="evidence-head">
        <span className="evidence-grade" data-grade={evidence.grade}>{evidence.grade}</span>
        {evidence.commit && <span className="evidence-commit" title={evidence.commit}>at {evidence.commit.slice(0, 7)}</span>}
        <button className="evidence-close" aria-label="Close" onClick={onClose}>×</button>
      </div>
      {/* A long path wraps after a slash, not in the middle of a name. */}
      {evidence.file && (
        <code className="evidence-file">
          {evidence.file.split('/').map((part, i) => <Fragment key={i}>{i > 0 && <>/<wbr /></>}{part}</Fragment>)}
          <wbr /><span className="evidence-lines">{reference.slice(evidence.file.length)}</span>
        </code>
      )}
      {evidence.symbol && <code className="evidence-symbol">{evidence.symbol}</code>}
      {evidence.quote && <pre className="evidence-quote" title={evidence.quote}>{evidence.quote}</pre>}
      {sourceUrl && <a className="btn-primary evidence-open" href={sourceUrl} target={sourceTarget(sourceUrl)} rel="noopener noreferrer">Open source</a>}
      {reference && <button className="btn-secondary" onClick={() => { void navigator.clipboard?.writeText(reference); setCopied(true) }} title="Copy the file and lines">{copied ? 'Copied' : 'Copy reference'}</button>}
    </div>
  )
}
