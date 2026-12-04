import { parseArgs, CliUsageError } from '../args.js';
import { printJson } from '../util.js';
import { ensureCanvasRunning } from '../../core/spawn.js';
import { createCanvas, deleteCanvas, duplicateCanvas, listCanvases, renameCanvas } from '../../core/canvas-client.js';

const USAGE = 'Usage: canvases list | create <name> | rename <id> <name> | duplicate <id> [name] | delete <id>';

export async function canvases(argv: string[]): Promise<void> {
  const { positionals } = parseArgs(argv, {});
  const [action, first, second] = positionals;

  await ensureCanvasRunning();

  switch (action) {
    case 'list':
      printJson(await listCanvases());
      return;
    case 'create':
      if (!first) throw new CliUsageError(USAGE);
      printJson(await createCanvas(first));
      return;
    case 'rename':
      if (!first || !second) throw new CliUsageError(USAGE);
      printJson(await renameCanvas(first, second));
      return;
    case 'duplicate':
      if (!first) throw new CliUsageError(USAGE);
      printJson(await duplicateCanvas(first, second));
      return;
    case 'delete':
      if (!first) throw new CliUsageError(USAGE);
      printJson(await deleteCanvas(first));
      return;
    default:
      throw new CliUsageError(USAGE);
  }
}
