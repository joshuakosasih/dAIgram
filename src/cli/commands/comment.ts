import { parseArgs, CliUsageError } from '../args.js';
import { printJson } from '../util.js';
import { ensureCanvasRunning } from '../../core/spawn.js';
import { describeComments, resolveComments } from '../../core/comment-ops.js';
import { addComment, deleteComment, reopenComment, replyToComment } from '../../core/canvas-client.js';

const ACTIONS = new Set(['list', 'add', 'reply', 'resolve', 'reopen', 'delete']);
const USAGE = 'Usage: comment list|add|reply|resolve|reopen|delete (see `help comment`)';

export async function comment(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, {
    open: { takesValue: false },
    resolved: { takesValue: false },
    element: { takesValue: true },
    at: { takesValue: true },
    note: { takesValue: true },
    frame: { takesValue: true }
  });
  const [action, ...args] = positionals;

  if (!action || !ACTIONS.has(action)) throw new CliUsageError(USAGE);

  await ensureCanvasRunning();

  switch (action) {
    case 'list': {
      if (flags.open && flags.resolved) throw new CliUsageError('Use only one of --open and --resolved');
      printJson(await describeComments(flags.open ? 'open' : flags.resolved ? 'resolved' : undefined, typeof flags.frame === 'string' ? flags.frame : undefined));
      return;
    }
    case 'add': {
      const [text] = args;
      if (!text) throw new CliUsageError('Usage: comment add <text> [--element <id>] [--at x,y]');
      const body: Record<string, unknown> = { text, from: 'agent' };
      if (flags.element) body.anchorElementId = flags.element;
      if (flags.at) {
        const parts = String(flags.at).split(',').map((part) => part.trim());
        if (parts.length !== 2 || parts.some((part) => part === '' || !Number.isFinite(Number(part)))) {
          throw new CliUsageError('--at needs x,y numbers');
        }
        Object.assign(body, { x: Number(parts[0]), y: Number(parts[1]) });
      }
      printJson(await addComment(body));
      return;
    }
    case 'reply': {
      const [id, text] = args;
      if (!id || !text) throw new CliUsageError('Usage: comment reply <id> <text>');
      printJson(await replyToComment(id, text));
      return;
    }
    case 'resolve': {
      if (args.length === 0) throw new CliUsageError('Usage: comment resolve <id> [<id> ...] [--note <text>]');
      const resolved = await resolveComments(args, typeof flags.note === 'string' ? flags.note : undefined);
      printJson({ success: true, resolved });
      return;
    }
    case 'reopen': {
      const [id] = args;
      if (!id) throw new CliUsageError('Usage: comment reopen <id>');
      printJson(await reopenComment(id));
      return;
    }
    case 'delete': {
      const [id] = args;
      if (!id) throw new CliUsageError('Usage: comment delete <id>');
      await deleteComment(id);
      printJson({ success: true, deleted: id });
      return;
    }
  }
}
