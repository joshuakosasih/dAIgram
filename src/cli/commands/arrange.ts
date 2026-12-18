import { parseArgs, CliUsageError } from '../args.js';
import { printJson } from '../util.js';
import { ensureCanvasRunning } from '../../core/spawn.js';
import {
  alignElements,
  distributeElements,
  setElementsLocked,
  groupElements,
  ungroupElements,
  Alignment,
  Direction
} from '../../core/geometry.js';
import { cloneElements, moveElements, reorderElements } from '../../core/bulk-ops.js';
import { routeArrowsStrict } from '../../core/canvas-client.js';
import { createContainer } from '../../core/container-ops.js';
import { COLOR_NAMES } from '../../core/diagram-layout.js';
import type { ColorName } from '../../core/diagram-layout.js';

const ALIGNMENTS = new Set(['left', 'center', 'right', 'top', 'middle', 'bottom']);
const DIRECTIONS = new Set(['horizontal', 'vertical']);

function parseIds(value: unknown, usage: string): string[] {
  if (typeof value !== 'string' || !value.trim()) {
    throw new CliUsageError(usage);
  }
  return value.split(',').map(s => s.trim()).filter(Boolean);
}

export async function arrange(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, {
    ids: { takesValue: true },
    to: { takesValue: true },
    group: { takesValue: true },
    offset: { takesValue: true },
    frame: { takesValue: true },
    dx: { takesValue: true },
    dy: { takesValue: true },
    title: { takesValue: true },
    color: { takesValue: true },
    padding: { takesValue: true },
    trunk: { takesValue: false }
  });

  const op = positionals[0];
  await ensureCanvasRunning();

  switch (op) {
    case 'align': {
      const ids = parseIds(flags.ids, 'Usage: arrange align --ids a,b,c --to left|center|right|top|middle|bottom');
      const to = flags.to as string | undefined;
      if (!to || !ALIGNMENTS.has(to)) {
        throw new CliUsageError('arrange align requires --to left|center|right|top|middle|bottom');
      }
      printJson(await alignElements(ids, to as Alignment));
      return;
    }
    case 'distribute': {
      const ids = parseIds(flags.ids, 'Usage: arrange distribute --ids a,b,c --to horizontal|vertical');
      const to = flags.to as string | undefined;
      if (!to || !DIRECTIONS.has(to)) {
        throw new CliUsageError('arrange distribute requires --to horizontal|vertical');
      }
      printJson(await distributeElements(ids, to as Direction));
      return;
    }
    case 'group': {
      const ids = parseIds(flags.ids, 'Usage: arrange group --ids a,b,c');
      printJson(await groupElements(ids));
      return;
    }
    case 'ungroup': {
      const groupId = flags.group as string | undefined;
      if (!groupId) throw new CliUsageError('Usage: arrange ungroup --group <groupId>');
      printJson(await ungroupElements(groupId));
      return;
    }
    case 'lock':
    case 'unlock': {
      const locked = op === 'lock';
      const ids = parseIds(flags.ids, `Usage: arrange ${op} --ids a,b,c`);
      const result = await setElementsLocked(ids, locked);
      printJson({ [locked ? 'locked' : 'unlocked']: true, ...result });
      return;
    }
    case 'duplicate': {
      const ids = parseIds(flags.ids, 'Usage: arrange duplicate --ids a,b,c [--offset 20,20] [--frame <name|id>]');
      let offsetX = 20, offsetY = 20;
      if (typeof flags.offset === 'string') {
        const parts = flags.offset.split(',').map(s => Number(s.trim()));
        if (parts.length !== 2 || parts.some(Number.isNaN)) {
          throw new CliUsageError('--offset expects "x,y"');
        }
        [offsetX, offsetY] = parts as [number, number];
      }
      const { copies, frameGrew } = await cloneElements(ids, { offsetX, offsetY, frame: typeof flags.frame === 'string' ? flags.frame : undefined });
      printJson({ success: true, count: copies.length, ids: copies.map(e => e.id), ...(frameGrew ? { frameGrew } : {}) });
      return;
    }
    case 'move': {
      const ids = parseIds(flags.ids, 'Usage: arrange move --ids a,b,c [--dx N] [--dy N]');
      const [dx, dy] = [flags.dx, flags.dy].map(v => (v === undefined ? 0 : Number(v)));
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new CliUsageError('--dx and --dy must be numbers');
      const moved = await moveElements(ids, dx!, dy!);
      printJson({ success: true, moved: moved.length, ids: moved });
      return;
    }
    case 'order': {
      const ids = parseIds(flags.ids, 'Usage: arrange order --ids a,b,c --to back|front');
      if (flags.to !== 'back' && flags.to !== 'front') throw new CliUsageError('arrange order requires --to back|front');
      printJson({ success: true, moved: await reorderElements(ids, flags.to) });
      return;
    }
    case 'container': {
      const ids = parseIds(flags.ids, 'Usage: arrange container --ids a,b,c --title <text> [--padding <n>] [--color <name>]');
      if (typeof flags.title !== 'string' || !flags.title) throw new CliUsageError('arrange container requires --title');
      const color = typeof flags.color === 'string' ? flags.color : undefined;
      if (color !== undefined && !COLOR_NAMES.includes(color as ColorName)) throw new CliUsageError(`--color must be ${COLOR_NAMES.join(', ')}`);
      printJson({ success: true, ...(await createContainer(ids, flags.title, { padding: typeof flags.padding === 'string' ? Number(flags.padding) : undefined, color: color as ColorName | undefined })) });
      return;
    }
    case 'route':
      printJson({ success: true, ...(await routeArrowsStrict(typeof flags.ids === 'string' ? parseIds(flags.ids, 'Usage: arrange route [--ids a,b,c] [--trunk]') : undefined, flags.trunk === true)) });
      return;
    default:
      throw new CliUsageError('Usage: arrange align|distribute|group|ungroup|lock|unlock|duplicate|move|order|route|container ...');
  }
}
