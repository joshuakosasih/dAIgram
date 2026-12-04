import { parseArgs, CliUsageError } from '../args.js';
import { note, printJson, readJsonInput } from '../util.js';
import { prepareElement, prepareElementUpdate } from '../../core/normalize.js';
import {
  batchCreateElementsStrict,
  updateElementStrict,
  deleteElementStrict,
  getElementStrict,
  getElements,
  searchElements,
  getCanvasSelection
} from '../../core/canvas-client.js';
import { ensureCanvasRunning } from '../../core/spawn.js';
import { pageOf } from '../../core/compact.js';
import { sceneSummary } from '../../core/bulk-ops.js';
import { fromFrameSpace, toFrameSpace } from '../../core/frames.js';
import type { FrameGrowth, FrameScope } from '../../core/frame-ops.js';
import { assertOnFrame, frameScope, growFrame as growFrameCore, intoFrame, overlapWarning } from '../../core/frame-ops.js';
import { ServerElement } from '../../types.js';

// apply: primary mutation command — {create:[], update:[], delete:[]} in one
// invocation; a bare JSON array is shorthand for {create: [...]}.
function normalizePatchUpdate(update: any): { id: string; updates: Record<string, unknown> } {
  if (!update || typeof update !== 'object' || Array.isArray(update)) {
    throw new CliUsageError('Every update entry must be an object with an "id"');
  }
  if (!update.id) throw new CliUsageError('Every update entry needs an "id"');

  const { id, set, ...rest } = update;
  if (set === undefined) {
    return { id, updates: rest };
  }
  if (!set || typeof set !== 'object' || Array.isArray(set)) {
    throw new CliUsageError('Update entry "set" must be an object');
  }
  if (Object.keys(rest).length > 0) {
    throw new CliUsageError('Use either direct update fields or "set", not both');
  }
  return { id, updates: set };
}


const optionalFrameScope = async (ref: unknown): Promise<FrameScope | undefined> =>
  typeof ref === 'string' ? frameScope(ref) : undefined;

async function growFrame(scope: FrameScope, shapes: ServerElement[]): Promise<FrameGrowth | undefined> {
  const grew = await growFrameCore(scope, shapes);
  if (grew?.overlaps) note(overlapWarning(grew.frame, grew.overlaps));
  return grew;
}

export async function apply(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { frame: { takesValue: true } });
  const input = await readJsonInput(positionals[0], 'patch');

  const patch: { create?: any[]; update?: any[]; delete?: string[] } =
    Array.isArray(input) ? { create: input } : input;

  if (!patch.create?.length && !patch.update?.length && !patch.delete?.length) {
    throw new CliUsageError('Patch has no create/update/delete operations');
  }

  await ensureCanvasRunning();
  const scope = await optionalFrameScope(flags.frame);

  // Resolve every update before the first write, so a bad one cannot leave the creates behind.
  const known = new Map((await getElements()).map(element => [element.id, element]));
  const creating = new Map<string, any>((patch.create ?? []).filter(el => el.id).map(el => [el.id, el]));
  const prepared = (patch.update ?? []).map(update => {
    const { id, updates } = normalizePatchUpdate(update);
    const existing = known.get(id);
    if (!existing && !creating.has(id)) throw new Error(`Element ${id} not found`);
    if (existing && scope) assertOnFrame(existing, scope.frame);
    return prepareElementUpdate(id, scope ? fromFrameSpace(updates, scope.frame) : updates, (existing ?? creating.get(id)).type);
  });

  if (scope) for (const id of patch.delete ?? []) { const target = known.get(id); if (target) assertOnFrame(target, scope.frame); }

  // An id both deleted and created is a replacement: the old element goes first, or the delete would remove the new one.
  // If the create then fails the originals are put back, so a failed patch does not lose them.
  const createIds = new Set((patch.create ?? []).map(el => el.id).filter(Boolean));
  const replaced = (patch.delete ?? []).filter(id => createIds.has(id) && known.has(id));
  const replacedSet = new Set(replaced);
  const originals = replaced.map(id => known.get(id)!);
  for (const id of replaced) await deleteElementStrict(id);
  const toDelete = (patch.delete ?? []).filter(id => !replacedSet.has(id));

  let created: ServerElement[] = [];
  if (patch.create?.length) {
    try {
      created = await batchCreateElementsStrict(patch.create.map(el => prepareElement(scope ? intoFrame(el, scope) : el)));
    } catch (error) {
      if (originals.length) await batchCreateElementsStrict(originals).catch(() => undefined);
      throw error;
    }
  }

  const updated: ServerElement[] = [];
  for (const update of prepared) updated.push(await updateElementStrict(update));
  const frameGrew = scope && (created.length || updated.length) ? await growFrame(scope, [...created, ...updated]) : undefined;

  const deleted: string[] = [];
  for (const id of toDelete) {
    await deleteElementStrict(id);
    deleted.push(id);
  }

  printJson({
    success: true,
    created: created.length,
    updated: updated.length,
    deleted: deleted.length,
    ...(replaced.length ? { replaced } : {}),
    scene: await sceneSummary(),
    ...(frameGrew ? { frameGrew } : {}),
    elements: created
  });
}

// add: batch create (alias for apply with a bare array); --one '<json>' for a
// single element without wrapping it in [].
export async function add(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { one: { takesValue: true }, frame: { takesValue: true } });

  let elements: any[];
  if (typeof flags.one === 'string') {
    try {
      elements = [JSON.parse(flags.one)];
    } catch (error) {
      throw new CliUsageError(`Invalid JSON in --one: ${(error as Error).message}`);
    }
  } else {
    const input = await readJsonInput(positionals[0], 'elements');
    elements = Array.isArray(input) ? input : [input];
  }

  await ensureCanvasRunning();
  const scope = await optionalFrameScope(flags.frame);
  const created = await batchCreateElementsStrict(elements.map(el => prepareElement(scope ? intoFrame(el, scope) : el)));
  const frameGrew = scope ? await growFrame(scope, created) : undefined;
  printJson({ success: true, count: created.length, ...(frameGrew ? { frameGrew } : {}), elements: created });
}

export async function update(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { set: { takesValue: true }, frame: { takesValue: true } });
  const id = positionals[0];
  if (!id) throw new CliUsageError('Usage: update <id> --set \'{"backgroundColor": "#ffc9c9"}\'');

  let updates: Record<string, unknown>;
  if (typeof flags.set === 'string') {
    try {
      updates = JSON.parse(flags.set);
    } catch (error) {
      throw new CliUsageError(`Invalid JSON in --set: ${(error as Error).message}`);
    }
  } else {
    updates = await readJsonInput(positionals[1], 'updates');
  }

  await ensureCanvasRunning();
  // Fetch the real type so text→label conversion skips text elements
  const existing = await getElementStrict(id);
  const scope = await optionalFrameScope(flags.frame);
  if (scope) assertOnFrame(existing, scope.frame);
  const element = await updateElementStrict(prepareElementUpdate(id, scope ? fromFrameSpace(updates, scope.frame) : updates, existing.type));
  const frameGrew = scope ? await growFrame(scope, [element]) : undefined;
  printJson({ success: true, ...(frameGrew ? { frameGrew } : {}), element: scope ? toFrameSpace(element, scope.frame) : element });
}

export async function del(argv: string[]): Promise<void> {
  const { positionals } = parseArgs(argv, {});
  if (positionals.length === 0) throw new CliUsageError('Usage: delete <id> [<id> ...]');

  await ensureCanvasRunning();
  for (const id of positionals) {
    await deleteElementStrict(id);
  }
  printJson({ success: true, deleted: positionals, count: positionals.length });
}

export async function get(argv: string[]): Promise<void> {
  const { positionals, flags } = parseArgs(argv, { frame: { takesValue: true } });
  const id = positionals[0];
  if (!id) throw new CliUsageError('Usage: get <id> [--frame <name|id>]');

  await ensureCanvasRunning();
  const element = await getElementStrict(id);
  const scope = await optionalFrameScope(flags.frame);
  if (scope) assertOnFrame(element, scope.frame);
  printJson(scope ? toFrameSpace(element, scope.frame) : element);
}

export async function selection(_argv: string[]): Promise<void> {
  await ensureCanvasRunning();
  const selectedElementIds = await getCanvasSelection();
  printJson({
    success: true,
    selectedElementIds,
    count: selectedElementIds.length
  });
}

// Coerce "true"/"false"/numeric strings so --filter locked=true works against
// real element values (the server search endpoint only compares raw strings).
function coerce(value: string): unknown {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null') return null;
  if (value.trim() !== '' && !Number.isNaN(Number(value))) return Number(value);
  return value;
}

function lookupPath(obj: any, dotPath: string): unknown {
  return dotPath.split('.').reduce((acc, key) => (acc == null ? acc : acc[key]), obj);
}

export async function query(argv: string[]): Promise<void> {
  const { flags } = parseArgs(argv, {
    type: { takesValue: true },
    bbox: { takesValue: true },
    frame: { takesValue: true },
    filter: { takesValue: true, repeatable: true },
    'filter-json': { takesValue: true },
    limit: { takesValue: true },
    offset: { takesValue: true },
    fields: { takesValue: true }
  });

  await ensureCanvasRunning();
  const scope = await optionalFrameScope(flags.frame);

  // type + bbox filter server-side via the search endpoint
  const queryParams = new URLSearchParams();
  if (typeof flags.type === 'string') queryParams.set('type', flags.type);
  if (typeof flags.bbox === 'string') {
    const parts = flags.bbox.split(',').map(s => Number(s.trim()));
    if (parts.length !== 4 || parts.some(Number.isNaN)) {
      throw new CliUsageError('--bbox expects "x_min,y_min,x_max,y_max"');
    }
    const [xMin, yMin, xMax, yMax] = parts as [number, number, number, number];
    const [ox, oy] = scope ? [scope.frame.x, scope.frame.y] : [0, 0];
    queryParams.set('x_min', String(xMin + ox));
    queryParams.set('y_min', String(yMin + oy));
    queryParams.set('x_max', String(xMax + ox));
    queryParams.set('y_max', String(yMax + oy));
  }

  let results = queryParams.size > 0
    ? await searchElements(queryParams)
    : await getElements();

  // key=value / nested / typed predicates filter client-side. Each k=v pair
  // matches on the coerced value (`locked=true` → boolean) OR the raw string
  // (`id=123` must still find id: "123").
  const predicates: Array<(el: ServerElement) => boolean> = [];
  for (const pair of (flags.filter as string[] | undefined) || []) {
    const eq = pair.indexOf('=');
    if (eq === -1) throw new CliUsageError(`--filter expects key=value, got "${pair}"`);
    const key = pair.slice(0, eq);
    const raw = pair.slice(eq + 1);
    const coerced = coerce(raw);
    predicates.push(el => {
      const actual = lookupPath(el, key);
      if (Array.isArray(actual)) {
        return actual.includes(raw) || actual.includes(coerced as never);
      }
      return actual === coerced || actual === raw;
    });
  }
  if (typeof flags['filter-json'] === 'string') {
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(flags['filter-json']);
    } catch (error) {
      throw new CliUsageError(`Invalid JSON in --filter-json: ${(error as Error).message}`);
    }
    for (const [key, expected] of Object.entries(obj)) {
      predicates.push(el => {
        const actual = lookupPath(el, key);
        if (Array.isArray(actual)) return actual.includes(expected as never);
        return actual === expected;
      });
    }
  }

  if (scope) results = results.filter(el => el.frameId === scope.frame.id).map(el => toFrameSpace(el, scope.frame));
  if (predicates.length > 0) {
    results = results.filter(el => predicates.every(matches => matches(el)));
  }

  const whole = (name: string): number | undefined => {
    const raw = flags[name];
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < (name === 'limit' ? 1 : 0)) throw new CliUsageError(`--${name} must be a whole number`);
    return value;
  };
  printJson(pageOf(results, { limit: whole('limit'), offset: whole('offset'), fields: typeof flags.fields === 'string' ? flags.fields.split(',').map(f => f.trim()).filter(Boolean) : undefined }));
}
