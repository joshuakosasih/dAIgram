import fs from 'fs';
import path from 'path';
import { CliUsageError, parseArgs } from '../args.js';
import { printJson } from '../util.js';
import { ensureCanvasRunning } from '../../core/spawn.js';
import { getElements } from '../../core/canvas-client.js';
import { frameScope } from '../../core/frame-ops.js';
import { checkEvidence, summarizeEvidence } from '../../core/evidence.js';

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
  const summary = summarizeEvidence(checkEvidence(scope ? all.filter(e => e.id === scope.id || e.frameId === scope.id) : all, read));
  printJson(summary);
  if (summary.problems.length || summary.invalid) process.exitCode = 1;
}
