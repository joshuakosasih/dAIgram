import { parseArgs, CliUsageError } from '../args.js';
import { note } from '../util.js';
import { ensureCanvasRunning } from '../../core/spawn.js';
import { loadAiConfig, envSecretResolver } from '../../ai/config.js';
import { runConversation } from '../../ai/runner.js';
import { createToolkit } from '../../ai/tools.js';
import { systemPrompt } from '../../ai/system.js';

const USAGE = 'Usage: ai ask <message> [--frame <name|id>]';

export async function ai(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { frame: { takesValue: true } });
  const [action, message] = positionals;
  if (action !== 'ask' || !message) throw new CliUsageError(USAGE);
  const config = loadAiConfig();

  await ensureCanvasRunning();
  const abort = new AbortController();
  const stop = (): void => abort.abort();
  process.once('SIGINT', stop);

  const frame = typeof flags.frame === 'string' ? flags.frame : undefined;
  const toolkit = createToolkit(frame);
  let failed = false;
  for await (const event of runConversation(message, {
    ...config,
    system: systemPrompt(frame),
    tools: toolkit.specs,
    callTool: toolkit.call,
    resolver: envSecretResolver(),
    signal: abort.signal
  })) {
    if (event.type === 'text') process.stdout.write(event.text);
    else if (event.type === 'tool') note(`${event.isError ? 'failed' : 'ran'} ${event.name}`);
    else if (event.type === 'error') { note(`error: ${event.message}`); failed = true; }
    else process.stdout.write('\n');
  }
  if (failed) process.exitCode = 1;
  process.off('SIGINT', stop);
}
