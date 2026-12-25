import { z } from 'zod';
import type { ServerElement } from '../types.js';

const FILE = z.string().min(1).max(300).refine(f => !/^[\\/]/.test(f) && !/(^|[\\/])\.\.([\\/]|$)/.test(f) && !/^[A-Za-z]:/.test(f) && !/[\u0000-\u001f]/.test(f), 'a path inside the repository, without .. or control characters');

/**
 * Where a node or an arrow came from, and how sure that is. `parsed`: a parser or extractor found it (exact, repeatable).
 * `cited`: a writer pointed at a place and quoted it; `verifyEvidence` checks the quote. `inferred`: nothing to check.
 */
export const EvidenceSchema = z.object({
  grade: z.enum(['parsed', 'cited', 'inferred']),
  file: FILE.optional(),
  /** 1-based, inclusive. */
  lines: z.tuple([z.number().int().min(1), z.number().int().min(1)]).refine(([a, b]) => a <= b, 'the first line is after the last').optional(),
  symbol: z.string().max(200).optional(),
  commit: z.string().regex(/^[0-9a-f]{7,64}$/).optional(),
  quote: z.string().min(1).max(400).optional()
}).strict().superRefine((e, ctx) => {
  if (e.grade !== 'inferred' && !e.file) ctx.addIssue({ code: 'custom', message: `${e.grade} evidence names a file`, path: ['file'] });
  if (e.grade === 'cited' && !e.quote) ctx.addIssue({ code: 'custom', message: 'cited evidence quotes the text it points at', path: ['quote'] });
  if (e.grade === 'cited' && !e.lines) ctx.addIssue({ code: 'custom', message: 'cited evidence gives the lines it points at', path: ['lines'] });
});
export type Evidence = z.infer<typeof EvidenceSchema>;

export type EvidenceStatus = 'ok' | 'unchecked' | 'file-missing' | 'lines-out-of-range' | 'quote-not-found';

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Whether the evidence holds against the file: for cited evidence, the quote is within the cited lines; for parsed, the place exists. */
export function verifyEvidence(evidence: Evidence, read: (file: string) => string | undefined): EvidenceStatus {
  return verifyLines(evidence, file => linesOf(read(file)));
}

const linesOf = (text: string | undefined): string[] | undefined =>
  text === undefined ? undefined : text === '' ? [] : text.replace(/\r?\n$/, '').split(/\r?\n/);

function verifyLines(evidence: Evidence, read: (file: string) => string[] | undefined): EvidenceStatus {
  if (evidence.grade === 'inferred' || !evidence.file) return 'unchecked';
  const lines = read(evidence.file);
  if (lines === undefined) return 'file-missing';
  if (!evidence.lines) return 'ok';
  const [first, last] = evidence.lines;
  if (last > lines.length) return 'lines-out-of-range';
  if (evidence.grade === 'parsed' || !evidence.quote) return 'ok';
  return squash(lines.slice(first - 1, last).join(' ')).includes(squash(evidence.quote)) ? 'ok' : 'quote-not-found';
}

/** A quote that would be found almost anywhere, or that is only a comment: finding it says little. */
export const isWeakQuote = (quote: string): boolean => quote.replace(/[^\p{L}\p{N}]/gu, '').length < 6 || /^\s*(\/\/|\/\*|<!--)/.test(quote);

export interface EvidenceReport { id: string; label?: string; evidence: Evidence; status: EvidenceStatus }

/** Every element that carries evidence, with whether it holds. An element whose stored evidence is not valid is reported as a problem, not skipped. */
export function checkEvidence(elements: readonly ServerElement[], read: (file: string) => string | undefined): { reports: EvidenceReport[]; invalid: string[] } {
  const labels = new Map(elements.filter(e => e.type === 'text' && e.containerId).map(e => [e.containerId!, String(e.text ?? '')]));
  const reports: EvidenceReport[] = [];
  const invalid: string[] = [];
  // Many elements cite one file: it is read and split once.
  const files = new Map<string, string[] | undefined>();
  const fileLines = (file: string): string[] | undefined => {
    if (!files.has(file)) files.set(file, linesOf(read(file)));
    return files.get(file);
  };
  for (const element of elements) {
    if (element.isDeleted || element.customData?.evidence === undefined) continue;
    const parsed = EvidenceSchema.safeParse(element.customData.evidence);
    if (!parsed.success) { invalid.push(element.id); continue; }
    const label = (element as { label?: { text?: string } }).label?.text ?? (element.text as string | undefined) ?? labels.get(element.id);
    reports.push({ id: element.id, ...(label ? { label } : {}), evidence: parsed.data, status: verifyLines(parsed.data, fileLines) });
  }
  return { reports, invalid };
}

/** The answer of a check: what was looked at, what does not hold, and the quotes that prove little. */
export function summarizeEvidence({ reports, invalid }: ReturnType<typeof checkEvidence>) {
  const problems = reports.filter(r => r.status !== 'ok' && r.status !== 'unchecked');
  const weak = reports.filter(r => r.status === 'ok' && r.evidence.grade === 'cited' && isWeakQuote(r.evidence.quote!));
  return {
    checked: reports.length,
    ok: reports.filter(r => r.status === 'ok').length,
    unchecked: reports.filter(r => r.status === 'unchecked').length,
    problems: problems.map(({ id, label, evidence: e, status }) => ({ id, ...(label ? { label } : {}), status, file: e.file, lines: e.lines })),
    // Not a failure: the quote is there, it just proves little.
    ...(weak.length ? { weak: weak.map(({ id, label, evidence: e }) => ({ id, ...(label ? { label } : {}), quote: e.quote, file: e.file, lines: e.lines })) } : {}),
    ...(invalid.length ? { invalid } : {})
  };
}
