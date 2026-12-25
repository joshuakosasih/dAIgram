import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import type { Request, Response } from 'express';
import { loadAiConfig, envSecretResolver } from './config.js';
import { settingsFromHeaders } from './request-settings.js';
import type { RequestAiSettings } from './request-settings.js';
import { Inbox, runConversation } from './runner.js';
import { hostToolsFromHeaders, loadHostTools } from './host-tools.js';
import type { HostTools, HostToolkit } from './host-tools.js';
import { createToolkit } from './tools.js';
import { canvasReach } from './canvas-reach.js';
import type { CanvasReach } from './canvas-reach.js';
import type { CanvasSummary } from '../core/canvas-registry.js';
import { frameScope } from '../core/frame-ops.js';
import { withCanvas } from '../core/canvas-client.js';
import logger from '../utils/logger.js';
import { systemPrompt } from './system.js';
import type { Message, Picture, RunEvent, SecretResolver } from './types.js';

const MAX_MESSAGE_CHARS = 4000;
const MAX_HISTORY_TURNS = 40;
const MAX_HISTORY_CHARS = 40000;
const KEPT_RUNS = 5;
const HEARTBEAT_MS = 15000;
// About 3 MB of picture: room for a large screenshot, and under what providers take.
const MAX_PICTURE_CHARS = 4_000_000;
const PICTURE_STARTS: Record<Picture['mediaType'], (bytes: Buffer) => boolean> = {
  'image/png': b => b.subarray(0, 4).toString('latin1') === '\x89PNG',
  'image/jpeg': b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': b => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'
};

export interface AiRouteOptions {
  resolver?: SecretResolver;
  // Every canvas there is; without it a run stays on its own.
  canvases?: () => CanvasSummary[];
}

interface Run {
  id: string;
  canvasId: string;
  events: RunEvent[];
  finished: boolean;
  abort: AbortController;
  inbox: Inbox;
  // Given to whoever started the run and never repeated: the id is shown to anyone on the canvas.
  key: string;
  listeners: Set<(event: RunEvent | null) => void>;
}

// Earlier turns as {role, text}; a string is the reason it was refused.
function parseHistory(history: unknown): Message[] | string {
  if (history === undefined) return [];
  if (!Array.isArray(history) || history.length > MAX_HISTORY_TURNS) return `history must be a list of at most ${MAX_HISTORY_TURNS} turns`;
  let chars = 0;
  const turns: Message[] = [];
  for (const turn of history as Array<{ role?: unknown; text?: unknown }>) {
    if ((turn?.role !== 'user' && turn?.role !== 'assistant') || typeof turn.text !== 'string' || !turn.text.trim()) return 'every history turn needs a role (user or assistant) and text';
    chars += turn.text.length;
    if (turn.text.length > MAX_MESSAGE_CHARS || chars > MAX_HISTORY_CHARS) return 'history is too long';
    turns.push({ role: turn.role, content: [{ type: 'text', text: turn.text }] });
  }
  if (turns.some((turn, i) => turn.role !== (i % 2 === 0 ? 'user' : 'assistant')) || (turns.length > 0 && turns.at(-1)!.role !== 'assistant')) return 'history must alternate user and assistant turns, starting with a user turn and ending with an assistant turn';
  return turns;
}

function holdsKey(run: Run, key: unknown): boolean {
  if (typeof key !== 'string') return false;
  const given = Buffer.from(key);
  const held = Buffer.from(run.key);
  return given.length === held.length && timingSafeEqual(given, held);
}

// A string is the reason it was refused.
function parsePicture(picture: unknown): Picture | string | undefined {
  if (picture === undefined) return undefined;
  const { mediaType, data } = (picture ?? {}) as { mediaType?: unknown; data?: unknown };
  const starts = typeof mediaType === 'string' && Object.hasOwn(PICTURE_STARTS, mediaType) ? PICTURE_STARTS[mediaType as Picture['mediaType']] : undefined;
  if (!starts) return `picture.mediaType must be one of: ${Object.keys(PICTURE_STARTS).join(', ')}`;
  if (typeof data !== 'string' || data.length > MAX_PICTURE_CHARS) return `picture.data must be base64 of at most ${MAX_PICTURE_CHARS} characters`;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0 || !starts(Buffer.from(data.slice(0, 16), 'base64'))) return `picture.data is not a base64 ${mediaType} file`;
  return { mediaType: mediaType as Picture['mediaType'], data };
}

// One run at a time per canvas. Its events are kept, so a late subscriber replays them and then follows the live stream.
export function createAiRouter(options: AiRouteOptions = {}): Router & { abortCanvas: (canvasId: string) => void } {
  const router = Router();
  const runs = new Map<string, Run>();
  const active = new Map<string, Run>();

  const push = (run: Run, event: RunEvent): void => {
    // Consecutive text deltas are merged in the buffer, so a replay stays small however long the reply was.
    const last = run.events.at(-1);
    if (event.type === 'text' && last?.type === 'text') run.events[run.events.length - 1] = { type: 'text', text: last.text + event.text };
    else run.events.push(event);
    // Warnings reach the container's console; the rest goes to the log file with the other info lines.
    if (event.type === 'error') logger.warn(`[ai ${run.id.slice(0, 8)}] run failed: ${event.message}`);
    for (const listener of run.listeners) listener(event);
  };

  const start = (canvasId: string, message: string, frame: string | undefined, history: Message[], picture?: Picture, own?: RequestAiSettings, host?: HostToolkit, reach?: CanvasReach): Run => {
    const config = loadAiConfig(process.env, own);
    const toolkit = createToolkit(frame, reach);
    const run: Run = { id: randomUUID(), canvasId, events: [], finished: false, abort: new AbortController(), inbox: new Inbox(), key: randomBytes(24).toString('base64url'), listeners: new Set() };
    runs.set(run.id, run);
    // Kept per canvas and never while under way: a run left behind on another canvas must stay readable and stoppable.
    const done = [...runs.values()].filter(r => r.canvasId === canvasId && r.finished);
    for (const old of done.slice(0, -KEPT_RUNS)) runs.delete(old.id);
    active.set(canvasId, run);
    const tag = `[ai ${run.id.slice(0, 8)}]`;
    logger.info(`${tag} started: canvas=${canvasId} model=${config.model} source=${own ? 'request' : 'server'} frame=${frame ?? 'none'} hostTools=${host?.specs.length ?? 0} otherCanvases=${frame ? 0 : reach?.others.size ?? 0} message=${message.length} chars picture=${picture ? `${picture.data.length} base64 chars` : 'none'} history=${history.length} turns`);
    // The tools reach the canvas through its HTTP address; the run's calls are scoped to this canvas.
    void withCanvas(canvasId, async () => {
      try {
        for await (const event of runConversation(message, {
          ...config,
          system: systemPrompt(frame, !!host, !!picture, !!reach),
          tools: [...toolkit.specs, ...(host?.specs ?? [])],
          callTool: (name, args) => (host?.owns(name) ? host.call(name, args, run.abort.signal) : toolkit.call(name, args)),
          resolver: own ? { resolve: async () => own.apiKey } : options.resolver ?? envSecretResolver(),
          history,
          picture,
          inbox: run.inbox,
          log: line => logger.info(`${tag} ${line}`),
          signal: run.abort.signal
        })) push(run, event);
      } finally {
        logger.info(`${tag} finished`);
        run.finished = true;
        if (active.get(canvasId) === run) active.delete(canvasId);
        for (const listener of run.listeners) listener(null);
      }
    });
    return run;
  };

  // The model for a request: the caller's own when it sent one, else the server's. A string is the reason it cannot be used.
  const modelFor = (req: Request): { own?: RequestAiSettings } | string => {
    try { return { own: settingsFromHeaders(req.headers) }; } catch (error) { return (error as Error).message; }
  };

  router.get('/status', (req: Request, res: Response) => {
    const chosen = modelFor(req);
    if (typeof chosen === 'string') { res.status(400).json({ error: chosen }); return; }
    try {
      const config = loadAiConfig(process.env, chosen.own);
      res.json({ enabled: true, provider: config.provider.id, model: config.model, source: chosen.own ? 'request' : 'server', busy: active.has(req.canvas.id) });
    } catch (error) {
      res.json({ enabled: false, reason: (error as Error).message, busy: active.has(req.canvas.id) });
    }
  });

  router.post('/runs', async (req: Request, res: Response) => {
    const { message, frame, history, picture } = (req.body ?? {}) as { message?: unknown; frame?: unknown; history?: unknown; picture?: unknown };
    if (typeof message !== 'string' || !message.trim()) { res.status(400).json({ error: 'message must be a non-empty string' }); return; }
    if (message.length > MAX_MESSAGE_CHARS) { res.status(400).json({ error: `message is longer than ${MAX_MESSAGE_CHARS} characters` }); return; }
    if (frame !== undefined && typeof frame !== 'string') { res.status(400).json({ error: 'frame must be a string' }); return; }
    const chosen = modelFor(req);
    if (typeof chosen === 'string') { res.status(400).json({ error: chosen }); return; }
    const turns = parseHistory(history);
    if (typeof turns === 'string') { res.status(400).json({ error: turns }); return; }
    const attached = parsePicture(picture);
    if (typeof attached === 'string') { res.status(400).json({ error: attached }); return; }
    if (typeof frame === 'string') {
      try { await withCanvas(req.canvas.id, () => frameScope(frame)); } catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
    }
    let reach: CanvasReach | undefined;
    try { reach = options.canvases && canvasReach(req.headers, req.canvas.id, options.canvases); } catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
    let requested: HostTools | undefined;
    try { requested = hostToolsFromHeaders(req.headers); } catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
    let host: HostToolkit | undefined;
    try { host = requested && await loadHostTools(requested); } catch (error) { res.status(502).json({ error: (error as Error).message }); return; }
    // Nothing is awaited between this check and the start of the run, so two requests cannot both pass it.
    const running = active.get(req.canvas.id);
    if (running) { res.status(409).json({ error: 'A run is already in progress', runId: running.id }); return; }
    try {
      const run = start(req.canvas.id, message, frame, turns, attached, chosen.own, host, reach);
      // With an address for ratings, the page offers thumbs on the run and posts them there itself.
      res.status(202).json({ runId: run.id, key: run.key, ratingUrl: process.env.DAIGRAM_AI_RATING_URL || undefined });
    } catch (error) {
      res.status(503).json({ error: (error as Error).message });
    }
  });

  router.get('/runs/:id/events', (req: Request, res: Response) => {
    const run = runs.get(String(req.params.id));
    if (!run || run.canvasId !== req.canvas.id) { res.status(404).json({ error: 'Unknown run' }); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    const send = (event: RunEvent): void => { res.write(`data: ${JSON.stringify(event)}\n\n`); };
    for (const event of run.events) send(event);
    if (run.finished) { res.end(); return; }
    const listener = (event: RunEvent | null): void => { if (event) send(event); else res.end(); };
    run.listeners.add(listener);
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), HEARTBEAT_MS);
    // The response closing is the reliable signal that the subscriber is gone; the request may close as soon as it is read.
    res.on('close', () => { clearInterval(heartbeat); run.listeners.delete(listener); });
  });

  router.post('/runs/:id/messages', (req: Request, res: Response) => {
    const run = runs.get(String(req.params.id));
    if (!run || run.canvasId !== req.canvas.id) { res.status(404).json({ error: 'Unknown run' }); return; }
    const { message, key } = (req.body ?? {}) as { message?: unknown; key?: unknown };
    // The run works with the starter's model, tools and canvases, so only they may direct it.
    if (!holdsKey(run, key)) { res.status(403).json({ error: 'Only whoever started this run can add to it' }); return; }
    if (typeof message !== 'string' || !message.trim()) { res.status(400).json({ error: 'message must be a non-empty string' }); return; }
    if (message.length > MAX_MESSAGE_CHARS) { res.status(400).json({ error: `message is longer than ${MAX_MESSAGE_CHARS} characters` }); return; }
    const refused = run.abort.signal.aborted ? 'The run has finished; send this as a new message' : run.inbox.add(message);
    if (refused) { res.status(409).json({ error: refused }); return; }
    res.status(202).json({ queued: true });
  });

  router.post('/runs/:id/stop', (req: Request, res: Response) => {
    const run = runs.get(String(req.params.id));
    if (!run || run.canvasId !== req.canvas.id) { res.status(404).json({ error: 'Unknown run' }); return; }
    run.abort.abort();
    res.json({ stopped: true });
  });

  return Object.assign(router, { abortCanvas: (canvasId: string): void => active.get(canvasId)?.abort.abort() });
}
