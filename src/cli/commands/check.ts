import { parseArgs } from '../args.js';
import { printJson } from '../util.js';
import { ensureCanvasRunning } from '../../core/spawn.js';
import { getElements } from '../../core/canvas-client.js';
import { frameScope } from '../../core/frame-ops.js';
import { checkLayout } from '../../core/layout-check.js';

// Reports what makes the diagram hard to read; the same check as the check_layout tool.
export async function check(argv: string[]): Promise<void> {
  const { flags } = parseArgs(argv, { frame: { takesValue: true } });
  await ensureCanvasRunning();
  const all = await getElements();
  const scope = typeof flags.frame === 'string' ? (await frameScope(flags.frame)).frame : undefined;
  printJson(checkLayout(scope ? all.filter(e => e.id === scope.id || e.frameId === scope.id) : all));
}
