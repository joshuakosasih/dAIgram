import { spawn } from 'node:child_process';
import { parseArgs, CliUsageError } from '../args.js';
import { printJson, note } from '../util.js';
import { ensureCanvasRunning } from '../../core/spawn.js';
import { EXPRESS_SERVER_URL } from '../../core/config.js';
import { CanvasGoneError, openPngEdit } from '../../core/png-edit.js';

const POLL_MS = 1000;

function openInBrowser(url: string): void {
  const [command, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
      : ['xdg-open', [url]];
  // Nothing to open with is not a failure: the address is printed.
  spawn(command, args as string[], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
}

export async function edit(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { 'no-open': { takesValue: false } });
  const input = positionals[0];
  if (!input) throw new CliUsageError('Name the PNG to edit');

  await ensureCanvasRunning();
  const session = await openPngEdit(input);
  const url = `${EXPRESS_SERVER_URL}/c/${session.canvas.id}`;
  note(`Editing ${session.file} at ${url}\nChanges are saved into the file as you draw. Press Ctrl+C when done.`);
  if (!flags['no-open']) openInBrowser(url);

  let stopping = false;
  let wake = (): void => undefined;
  const stop = (): void => { stopping = true; wake(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  let problem = '';
  for (let last = false; !last;) {
    if (!stopping) await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, POLL_MS); });
    // Stopping takes what is there now, after a full look; until then, wait for the drawing to settle.
    last = stopping;
    try {
      if (last) await session.settle();
      if (await session.save(last)) note(`Saved ${session.file}`);
      problem = '';
    } catch (error) {
      const message = (error as Error).message;
      if (last || error instanceof CanvasGoneError) {
        const kept = error instanceof CanvasGoneError ? '' : ` The drawing may still be on the canvas at ${url}`;
        throw new Error(`${message}\n${session.saves ? 'The file holds the last save.' : 'The file was not changed.'}${kept}`);
      }
      if (message !== problem) note(`Not saved: ${message}`);
      problem = message;
    }
  }

  const removed = await session.close();
  if (!removed) note(`A tab is still open on the canvas, so it is kept at ${url}: anything drawn there from now on is not saved into the file. Delete it in the Canvases panel when done.`);
  printJson({ success: true, file: session.file, saves: session.saves, ...(session.backup ? { backup: session.backup } : {}), ...(removed ? {} : { canvas: url }) });
}
