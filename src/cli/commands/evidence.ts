import fs from 'fs';
import path from 'path';
import { CliUsageError, parseArgs } from '../args.js';
import { printJson } from '../util.js';
import { ensureCanvasRunning } from '../../core/spawn.js';
import { getElements } from '../../core/canvas-client.js';
import { frameScope } from '../../core/frame-ops.js';
import { checkEvidence, isWeakQuote } from '../../core/evidence.js';

// Checks the evidence on the canvas against the files it names, which are read from here (the canvas server may be elsewhere).
export async function evidence(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { root: { takesValue: true }, frame: { takesValue: true } });
  if (positionals[0] !== 'check') throw new CliUsageError('Usage: daigram evidence check [--root <dir>] [--frame <name|id>]');
  const root = fs.realpathSync(path.resolve(typeof flags.root === 'string' ? flags.root : '.'));
  await ensureCanvasRunning();
  const all = await getElements();
  const scope = typeof flags.frame === 'string' ? (await frameScope(flags.frame)).frame : undefined;
  const read = (file: string): string | undefined => {
    try {
      const real = fs.realpathSync(path.resolve(root, file));
      const inside = path.relative(root, real);
      return inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside) ? undefined : fs.readFileSync(real, 'utf-8');
    } catch {
      return undefined;
    }
  };
  const { reports, invalid } = checkEvidence(scope ? all.filter(e => e.id === scope.id || e.frameId === scope.id) : all, read);
  const problems = reports.filter(r => r.status !== 'ok' && r.status !== 'unchecked');
  const weak = reports.filter(r => r.status === 'ok' && r.evidence.grade === 'cited' && isWeakQuote(r.evidence.quote!));
  printJson({
    checked: reports.length,
    ok: reports.filter(r => r.status === 'ok').length,
    unchecked: reports.filter(r => r.status === 'unchecked').length,
    problems: problems.map(({ id, label, evidence: e, status }) => ({ id, ...(label ? { label } : {}), status, file: e.file, lines: e.lines })),
    // Not a failure: the quote is there, it just proves little.
    ...(weak.length ? { weak: weak.map(({ id, label, evidence: e }) => ({ id, ...(label ? { label } : {}), quote: e.quote, file: e.file, lines: e.lines })) } : {}),
    ...(invalid.length ? { invalid } : {})
  });
  if (problems.length || invalid.length) process.exitCode = 1;
}
