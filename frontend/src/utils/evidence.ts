import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'

/** Where an element came from and how sure that is (the `evidence` of its customData). */
export interface EvidenceInfo { grade: 'parsed' | 'cited' | 'inferred'; file?: string; lines?: [number, number]; symbol?: string; commit?: string; quote?: string }

const GRADES = ['parsed', 'cited', 'inferred']

/** What customData holds, when it is evidence the card can show: other tools can write anything there, and the card must not fail on it. */
export function evidenceOf(element: ExcalidrawElement): EvidenceInfo | undefined {
  const found = (element.customData as { evidence?: Record<string, unknown> } | undefined)?.evidence
  if (!found || typeof found !== 'object' || !GRADES.includes(found.grade as string)) return undefined
  const text = (key: string): string | undefined => (typeof found[key] === 'string' ? (found[key] as string) : undefined)
  const lines = Array.isArray(found.lines) && found.lines.length === 2 && found.lines.every((n) => Number.isInteger(n)) ? (found.lines as [number, number]) : undefined
  return { grade: found.grade as EvidenceInfo['grade'], file: text('file'), lines, symbol: text('symbol'), commit: text('commit'), quote: text('quote') }
}

/** A file and its lines in the form editors and `grep` use: `src/pay.ts:5-7`. */
export const evidenceReference = (e: EvidenceInfo): string =>
  e.file ? `${e.file}${e.lines ? `:${e.lines[0] === e.lines[1] ? e.lines[0] : `${e.lines[0]}-${e.lines[1]}`}` : ''}` : ''
