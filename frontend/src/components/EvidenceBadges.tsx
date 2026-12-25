import { useCallback, useState } from 'react'
import type { CSSProperties } from 'react'
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import { evidenceOf, evidenceReference } from '../utils/evidence'
import { badgePoint } from '../utils/evidenceHit'
import { shownAt } from '../utils/links'
import { EvidenceCard } from './EvidenceCard'

interface Props {
  elements: readonly ExcalidrawElement[]
  template: string | null
  /** A selected element's corner is a resize handle: its badge moves clear of it. */
  selected: Readonly<Record<string, boolean>>
  toScreen: (point: { x: number; y: number }) => { x: number; y: number }
  zoom: number
}

export function EvidenceBadges({ elements, template, selected, toScreen, zoom }: Props): JSX.Element | null {
  const [openId, setOpenId] = useState<string | null>(null)
  const close = useCallback(() => setOpenId(null), [])
  // Zoomed far out the badges would pile up on a diagram too small to read.
  if (zoom < 0.4) return null
  const scale = Math.min(1, Math.max(0.6, zoom))
  const labels = new Map(elements.flatMap((e) => (e.type === 'text' && e.containerId && !e.isDeleted ? [[e.containerId, e] as const] : [])))
  const byId = new Map(elements.map((e) => [e.id, e]))
  let card: JSX.Element | null = null

  const badges = (
    <>
      {elements.map((element) => {
        const evidence = !element.isDeleted && evidenceOf(element)
        if (!evidence) return null
        const label = labels.get(element.id)
        const point = badgePoint(element, label)
        if (!shownAt(element, byId, point)) return null
        const at = toScreen(point)
        if (openId === element.id) card = <EvidenceCard key={element.id} evidence={evidence} sourceTemplate={template} at={at} onClose={close} />
        const title = [evidence.grade, evidenceReference(evidence)].filter(Boolean).join(' · ')
        return (
          <button
            key={element.id}
            className="evidence-badge"
            data-grade={evidence.grade}
            data-beside={element.type === 'arrow' && label ? true : undefined}
            data-selected={(element.type !== 'arrow' && selected[element.id]) || undefined}
            title={title}
            aria-label={`Evidence: ${title}`}
            aria-expanded={openId === element.id}
            style={{ left: at.x, top: at.y, '--scale': scale } as CSSProperties}
            onClick={() => setOpenId(openId === element.id ? null : element.id)}
          >{'</>'}</button>
        )
      })}
    </>
  )
  return <div className="comment-layer evidence-layer">{badges}{card}</div>
}
