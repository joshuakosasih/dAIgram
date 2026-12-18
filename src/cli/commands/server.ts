import { parseArgs } from '../args.js';
import { printJson, note } from '../util.js';
import { ensureCanvasRunning, stopCanvas, canvasPort, isCanvasHealth, foreignServiceError } from '../../core/spawn.js';
import { getHealth, getSyncStatus } from '../../core/canvas-client.js';
import { EXPRESS_SERVER_URL } from '../../core/config.js';
import { readPidFile } from '../../core/pidfile.js';
import { packageVersion, versionMismatch } from '../../core/version.js';

export async function start(argv: string[]): Promise<void> {
  parseArgs(argv, {});

  // Explicit start is user intent — it overrides the auto-start opt-outs
  const result = await ensureCanvasRunning({ force: true });
  if (!result.spawned) {
    note(`Canvas server already running at ${result.url}`);
  }
  printJson({
    running: true,
    url: result.url,
    spawned: result.spawned,
    pid: readPidFile(canvasPort()) ?? undefined
  });
}

export async function stop(argv: string[]): Promise<void> {
  parseArgs(argv, {});
  const result = await stopCanvas();
  printJson(result);
}

export async function status(argv: string[]): Promise<void> {
  parseArgs(argv, {});

  let health;
  try {
    health = await getHealth();
  } catch {
    printJson({ running: false, url: EXPRESS_SERVER_URL });
    const error = new Error(`Canvas server is not running at ${EXPRESS_SERVER_URL}`);
    (error as any).code = 'CANVAS_UNREACHABLE';
    (error as any).quiet = true; // JSON above already tells the story
    throw error;
  }

  if (!isCanvasHealth(health)) {
    printJson({
      running: false,
      url: EXPRESS_SERVER_URL,
      conflict: 'another service (or a pre-1.1 canvas build) is answering at this URL'
    });
    const error = foreignServiceError();
    (error as any).quiet = true;
    throw error;
  }

  let sync: Record<string, unknown> = {};
  try {
    sync = await getSyncStatus();
  } catch { /* health is enough */ }

  // The sync status repeats the counts above under other names, and a timestamp nobody asked for.
  const { success: _ok, timestamp: _at, elementCount: _count, websocketClients: _clients, ...rest } = sync;
  const cli = packageVersion();
  const mismatch = versionMismatch(cli, health.version, health.durable_state_enabled);
  if (mismatch) note(`warning: ${mismatch}`);
  printJson({
    running: true,
    url: EXPRESS_SERVER_URL,
    // `server` is absent on servers before 0.4.0.
    version: { cli, server: health.version, match: !mismatch, ...(mismatch ? { note: mismatch } : {}) },
    // Prefer the pid the server reports about itself; the pidfile can be stale
    pid: health.pid ?? readPidFile(canvasPort()) ?? undefined,
    // The counts are those of one canvas: the one the command is working on.
    canvas: health.canvas,
    elements: health.elements_count,
    browserClients: health.websocket_clients,
    // Older servers predate the headless renderer and only report tabs
    renderers: health.renderers ?? { node: false, browser: health.websocket_clients },
    ...rest
  });
}
