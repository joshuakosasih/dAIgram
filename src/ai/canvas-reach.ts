import type { IncomingHttpHeaders } from 'node:http';
import { isCanvasId } from '../core/canvas-id.js';
import type { CanvasSummary } from '../core/canvas-registry.js';

export const CANVASES_HEADER = 'x-ai-canvases';
const MAX_ENTRIES = 200;

// The other canvases one run may reach, fixed when it starts.
export interface CanvasReach {
  own: string;
  // uid, not only id: a removed canvas's id can be taken by a new one, which nobody allowed.
  others: ReadonlyMap<string, { uid: string; write: boolean }>;
  list(): CanvasSummary[];
}

// AI_CANVASES says who may name them. Unset: nobody, a run stays on its canvas. "all": every canvas, for a server where
// whoever can ask can open them all anyway. "header": only those a proxy in front names in X-AI-Canvases ("id" or "id:read").
// The header only narrows, under either value.
export function canvasReach(headers: IncomingHttpHeaders, own: string, list: () => CanvasSummary[], env: NodeJS.ProcessEnv = process.env): CanvasReach | undefined {
  const mode = env.AI_CANVASES?.trim() ?? '';
  const header = headers[CANVASES_HEADER];
  if (!mode) {
    if (header !== undefined) throw new Error('This server does not let a run reach other canvases');
    return undefined;
  }
  if (mode !== 'all' && mode !== 'header') throw new Error('AI_CANVASES must be all or header');
  if (mode === 'header' && header === undefined) return undefined;

  let named: Map<string, boolean> | undefined;
  if (header !== undefined) {
    const entries = String(header).split(',').map(entry => entry.trim()).filter(Boolean);
    if (entries.length > MAX_ENTRIES) throw new Error(`X-AI-Canvases names more than ${MAX_ENTRIES} canvases`);
    named = new Map();
    for (const entry of entries) {
      const [id = '', access, ...rest] = entry.split(':');
      if (!isCanvasId(id) || (access !== undefined && access !== 'read') || rest.length) throw new Error('X-AI-Canvases must be a comma-separated list of canvas ids, each optionally followed by :read');
      // Named twice, the narrower access holds.
      named.set(id, (named.get(id) ?? true) && access === undefined);
    }
  }
  const others = new Map<string, { uid: string; write: boolean }>();
  for (const { id, uid } of list()) {
    const write = named ? named.get(id) : true;
    if (id !== own && write !== undefined) others.set(id, { uid, write });
  }
  return others.size ? { own, others, list } : undefined;
}

// Whether a request that may reach `mine` may also direct a run that reaches `theirs`.
export const covers = (mine: CanvasReach | undefined, theirs: CanvasReach): boolean =>
  [...theirs.others].every(([id, { uid, write }]) => {
    const own = mine?.others.get(id);
    return own?.uid === uid && (own.write || !write);
  });
