import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'

/** Where an element came from and how sure that is (the `evidence` of its customData). */
export interface EvidenceInfo { grade: 'parsed' | 'cited' | 'inferred'; file?: string; lines?: [number, number]; symbol?: string; commit?: string; quote?: string }

const GRADES = ['parsed', 'cited', 'inferred']

export function evidenceOf(element: ExcalidrawElement): EvidenceInfo | undefined {
  const found = (element.customData as { evidence?: EvidenceInfo } | undefined)?.evidence
  return found && GRADES.includes(found.grade) ? found : undefined
}

/** A file and its lines in the form editors and `grep` use: `src/pay.ts:5-7`. */
export const evidenceReference = (e: EvidenceInfo): string =>
  e.file ? `${e.file}${e.lines ? `:${e.lines[0] === e.lines[1] ? e.lines[0] : `${e.lines[0]}-${e.lines[1]}`}` : ''}` : ''
