import { useLayoutEffect, useRef, useState } from 'react'

const PANEL = '.selected-shape-actions .panelColumn'

/**
 * A place at the end of the editor's own format panel (Stroke, Background, Actions…), for what belongs with those. The panel is the
 * editor's and is drawn and dropped as the selection changes, so the slot is put back wherever it is found; null while there is no panel.
 */
export function usePanelSlot(wanted: boolean): HTMLElement | null {
  const host = useRef<HTMLElement | null>(null)
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    host.current ??= document.createElement('div')
    const column = wanted ? document.querySelector<HTMLElement>(PANEL) : null
    if (column && host.current.parentElement !== column) column.appendChild(host.current)
    if (!column) host.current.remove()
    const next = column ? host.current : null
    if (next !== slot) setSlot(next)
  })
  return slot
}
