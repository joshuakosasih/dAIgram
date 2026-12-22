import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import { evidenceOf, evidenceReference, evidenceUrl, sourceTarget } from '../utils/evidence'
import { badgePoint } from '../utils/evidenceHit'
import { shownAt } from '../utils/links'

interface Props {
  elements: readonly ExcalidrawElement[]
  template: string | null
  /** A selected element has its card, and its corner is a resize handle: no badge over it. */
  selected: Readonly<Record<string, boolean>>
  toScreen: (point: { x: number; y: number }) => { x: number; y: number }
  /** For a badge with no address to open: shows the element's card. */
  onSelect: (id: string) => void
}

export function EvidenceBadges({ elements, template, selected, toScreen, onSelect }: Props): JSX.Element {
  const labels = new Map(elements.flatMap((e) => (e.type === 'text' && e.containerId && !e.isDeleted ? [[e.containerId, e] as const] : [])))
  const byId = new Map(elements.map((e) => [e.id, e]))
  return (
    <div className="comment-layer evidence-layer">
      {elements.map((element) => {
        const evidence = !element.isDeleted && !selected[element.id] && evidenceOf(element)
        if (!evidence) return null
        const point = badgePoint(element, labels.get(element.id))
        if (!shownAt(element, byId, point)) return null
        const at = toScreen(point)
        const url = evidenceUrl(template, evidence)
        const title = [evidence.grade, evidenceReference(evidence)].filter(Boolean).join(' · ')
        const props = { className: 'evidence-badge', 'data-grade': evidence.grade, title, 'aria-label': `Evidence: ${title}`, style: { left: at.x, top: at.y } }
        return url
          ? <a key={element.id} {...props} href={url} target={sourceTarget(url)} rel="noopener noreferrer">{'</>'}</a>
          : <button key={element.id} {...props} onClick={() => onSelect(element.id)}>{'</>'}</button>
      })}
    </div>
  )
}
