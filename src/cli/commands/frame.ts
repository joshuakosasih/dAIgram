import { parseArgs, CliUsageError } from '../args.js';
import { printJson } from '../util.js';
import { ensureCanvasRunning } from '../../core/spawn.js';
import { addFrame, deleteFrame, listFrameSummaries, reorderFrame } from '../../core/frame-ops.js';
import { addFrameAround, moveElementsToFrame } from '../../core/bulk-ops.js';

const USAGE = 'Usage: frame list | add <name> [--width N] [--height N | --around a,b,c [--padding N]] | adopt <name|id> --ids a,b,c | reorder <name|id> <position> | delete <name|id>\n  reorder changes the tab order only (position 1 = first tab); no frame or shape moves.\n  list and add report canvasX/canvasY in canvas coordinates; every --frame option uses coordinates relative to the frame instead.';

const size = (flags: Record<string, unknown>, name: string): number | undefined => {
  const raw = flags[name];
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new CliUsageError(`--${name} must be a positive number`);
  return value;
};

const ids = (value: string): string[] => value.split(',').map(s => s.trim()).filter(Boolean);

export async function frame(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { width: { takesValue: true }, height: { takesValue: true }, around: { takesValue: true }, padding: { takesValue: true }, ids: { takesValue: true } });
  const [action, ref, position] = positionals;
  if (action !== 'list' && action !== 'add' && action !== 'adopt' && action !== 'delete' && action !== 'reorder') throw new CliUsageError(USAGE);

  await ensureCanvasRunning();

  switch (action) {
    case 'list':
      printJson(await listFrameSummaries());
      return;
    case 'add':
      if (!ref) throw new CliUsageError('Usage: frame add <name> [--width N] [--height N | --around a,b,c [--padding N]]');
      if (typeof flags.around === 'string') {
        const padding = flags.padding === undefined ? undefined : Number(flags.padding);
        if (padding !== undefined && !(padding >= 0)) throw new CliUsageError('--padding must be a number of at least 0');
        printJson({ success: true, ...(await addFrameAround(ref, ids(flags.around), padding)) });
        return;
      }
      printJson({ success: true, frame: await addFrame(ref, { width: size(flags, 'width'), height: size(flags, 'height') }) });
      return;
    case 'adopt':
      if (!ref || typeof flags.ids !== 'string') throw new CliUsageError('Usage: frame adopt <name|id> --ids a,b,c (puts them on the frame without moving them)');
      printJson({ success: true, ...(await moveElementsToFrame(ids(flags.ids), ref)) });
      return;
    case 'reorder': {
      const slot = Number(position);
      if (!ref || !Number.isInteger(slot) || slot < 1) throw new CliUsageError('Usage: frame reorder <name|id> <position> (1 = first tab; no frame moves)');
      printJson({ success: true, order: await reorderFrame(ref, slot) });
      return;
    }
    case 'delete':
      if (!ref) throw new CliUsageError('Usage: frame delete <name|id>');
      printJson({ success: true, ...(await deleteFrame(ref)) });
      return;
  }
}
