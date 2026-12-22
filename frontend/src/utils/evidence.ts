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

/**
 * The address of the source, from the host's template. The evidence is whatever was written on the element, so the path is
 * escaped and kept relative; null when the template asks for something the evidence does not have.
 */
export function evidenceUrl(template: string | null, e: EvidenceInfo): string | null {
  if (!template || !e.file || /^[\\/]/.test(e.file)) return null
  const parts = e.file.split(/[\\/]/).filter((part) => part !== '' && part !== '.')
  if (!parts.length || parts.includes('..')) return null
  let file: string
  try {
    file = parts.map(encodeURIComponent).join('/')
  } catch {
    // Half of a surrogate pair cannot be written in an address, and this runs while the page renders.
    return null
  }
  const values: Record<string, string | undefined> = {
    file,
    start: e.lines && String(e.lines[0]),
    end: e.lines && String(e.lines[1]),
    commit: e.commit && /^[0-9a-f]{7,64}$/.test(e.commit) ? e.commit : undefined
  }
  let missing = false
  const url = template.replace(/\{(file|start|end|commit)\}/g, (_, name: string) => values[name] ?? ((missing = true), ''))
  return missing ? null : url
}

/** A web page opens in a new tab; an editor's address (vscode://…) is handed to the system without leaving a blank one. */
export const sourceTarget = (url: string): '_blank' | '_self' => (/^https?:/i.test(url) ? '_blank' : '_self')

export const openSource = (url: string): void => { window.open(url, sourceTarget(url), 'noopener') }
