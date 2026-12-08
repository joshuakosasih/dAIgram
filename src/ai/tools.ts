import { tools as mcpTools } from '../core/mcp-tools.js';
import { callExcalidrawTool } from '../core/mcp-dispatch.js';
import { getElementFromCanvas, getElements } from '../core/canvas-client.js';
import { withCompanions } from '../core/bulk-ops.js';
import { arrowEnds } from '../core/layout-check.js';
import type { ServerElement } from '../types.js';
import { assertOnFrame, frameScope } from '../core/frame-ops.js';
import { describeComments } from '../core/comment-ops.js';
import type { ToolSpec } from './types.js';

// Canvas work only. Nothing here reaches a shell, a file, the network or a whole-canvas wipe.
const ALLOWED = [
  'describe_scene', 'list_frames', 'add_frame',
  'batch_create_elements', 'update_element', 'delete_element', 'delete_elements', 'get_element', 'query_elements',
  'move_elements', 'duplicate_elements', 'reorder_elements', 'fit_to_text', 'move_elements_to_frame', 'route_arrows', 'check_layout', 'layout_diagram', 'extract_diagram', 'diff_diagram', 'update_diagram',
  'read_diagram_guide',
  'list_comments', 'add_comment', 'reply_to_comment', 'resolve_comments', 'reopen_comment'
];

// Inside a frame the model cannot add frames or new comments, or see the other frames, and every tool is held to that frame.
const NOT_IN_A_FRAME = new Set(['add_frame', 'add_comment', 'list_frames', 'move_elements_to_frame']);
const TAKES_FRAME = new Set(['describe_scene', 'batch_create_elements', 'update_element', 'get_element', 'query_elements', 'list_comments', 'check_layout', 'duplicate_elements', 'layout_diagram', 'extract_diagram', 'diff_diagram', 'update_diagram']);
// Tools that act on elements by id: in a frame, every element they would touch must be on it.
const BY_IDS: Record<string, (args: Record<string, unknown>) => string[]> = {
  delete_element: a => [String(a.id)],
  delete_elements: a => idList(a.ids),
  move_elements: a => idList(a.ids),
  reorder_elements: a => idList(a.ids),
  fit_to_text: a => idList(a.ids),
  duplicate_elements: a => idList(a.elementIds),
  route_arrows: a => idList(a.ids)
};
const idList = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);
const COMMENT_IDS: Record<string, (args: Record<string, unknown>) => string[]> = {
  reply_to_comment: a => [String(a.id)],
  reopen_comment: a => [String(a.id)],
  resolve_comments: a => (Array.isArray(a.ids) ? a.ids.map(String) : [])
};

export interface Toolkit {
  specs: ToolSpec[];
  call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
}

async function run(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const result = await callExcalidrawTool(name, args);
  const text = result.content.map(part => (part.type === 'text' ? part.text : '')).filter(Boolean).join('\n');
  return { text, isError: result.isError === true };
}

// Scope is enforced here, not left to the prompt: canvas text and comments are written by other people.
// An arrow may only bind to shapes of the same frame (or of the same batch).
async function assertBindingsIn(elements: Array<Record<string, unknown>>, created: Set<string>, frameId: string): Promise<void> {
  for (const element of elements) {
    for (const ref of [element.startElementId, element.endElementId]) {
      if (typeof ref !== 'string' || created.has(ref)) continue;
      const target = await getElementFromCanvas(ref);
      if (target?.frameId !== frameId) throw new Error(`Element ${ref} is not on this frame, so an arrow cannot bind to it`);
    }
  }
}

// A create that reuses an id would silently overwrite that element.
async function assertNewIds(batch: Array<Record<string, unknown>>): Promise<void> {
  const seen = new Set<string>();
  for (const element of batch) {
    if (typeof element.id !== 'string') continue;
    if (seen.has(element.id) || await getElementFromCanvas(element.id)) throw new Error(`An element with id ${element.id} already exists`);
    seen.add(element.id);
  }
}

async function assertCreatableIn(batch: Array<Record<string, unknown>>, frameId: string): Promise<void> {
  if (batch.some(element => element.type === 'frame')) throw new Error('Frames cannot be created inside a frame');
  await assertBindingsIn(batch, new Set(batch.map(e => e.id).filter((id): id is string => typeof id === 'string')), frameId);
}

// By-id tools pull in what belongs with the ids (a shape's label, the rest of its group), so the check covers those too.
// Moving or deleting a shape also changes the arrows joined to it, so an arrow on another frame joined to it stops that.
async function assertWithinFrame(name: string, ids: string[], frameId: string): Promise<void> {
  if (name === 'route_arrows' && ids.length === 0) throw new Error('In a frame, route_arrows needs the ids of the arrows to route');
  if (ids.length === 0) return;
  const all = await getElements();
  const byId = new Map(all.map(e => [e.id, e]));
  const endsOf = (arrow: ServerElement): string[] => arrowEnds(arrow).filter((x): x is string => !!x);
  const touched = name === 'route_arrows' ? ids.flatMap(id => [id, ...endsOf(byId.get(id) ?? ({} as ServerElement))]) : withCompanions(all, ids).map(e => e.id);
  for (const id of touched) {
    const element = byId.get(id);
    if (!element) throw new Error(`Element ${id} not found`);
    // A label belongs wherever its shape is.
    const home = element.type === 'text' && element.containerId ? byId.get(element.containerId) ?? element : element;
    if (home.frameId !== frameId) throw new Error(`Element ${id} is not on this frame, so ${name} cannot act on it`);
  }
  if (name === 'delete_element' || name === 'delete_elements' || name === 'move_elements') {
    const gone = new Set(touched);
    const outside = all.find(e => (e.type === 'arrow' || e.type === 'line') && e.frameId !== frameId && endsOf(e).some(end => gone.has(end)));
    if (outside) throw new Error(`Arrow ${outside.id} on another frame is joined to one of these elements, so ${name} would change it`);
  }
}

export function createToolkit(frame?: string): Toolkit {
  const names = new Set(ALLOWED.filter(name => !(frame && NOT_IN_A_FRAME.has(name))));
  return {
    specs: mcpTools.filter(t => names.has(t.name)).map(t => ({ name: t.name, description: t.description ?? '', inputSchema: t.inputSchema as Record<string, unknown> })),
    async call(name, args) {
      if (!names.has(name)) throw new Error(`The tool "${name}" is not available.`);
      if (name === 'update_element' && args.type === 'frame') throw new Error('An element cannot be turned into a frame');
      const batch = name === 'batch_create_elements' && Array.isArray(args.elements) ? (args.elements as Array<Record<string, unknown>>) : [];
      await assertNewIds(batch);
      if (!frame) return run(name, args);
      const { frame: scoped } = (await frameScope(frame));
      if (name === 'delete_element') {
        const element = await getElementFromCanvas(String(args.id));
        if (!element) throw new Error(`Element ${String(args.id)} not found`);
        assertOnFrame(element, scoped);
      }
      if (name === 'batch_create_elements') await assertCreatableIn(batch, scoped.id);
      if (name === 'update_element') await assertBindingsIn([args], new Set(), scoped.id);
      const byIds = BY_IDS[name]?.(args);
      if (byIds) await assertWithinFrame(name, byIds, scoped.id);
      const commentIds = COMMENT_IDS[name]?.(args);
      if (commentIds) {
        const inFrame = new Set((await describeComments(undefined, frame)).map(c => (c as { id: string }).id));
        const outside = commentIds.find(id => !inFrame.has(id));
        if (outside) throw new Error(`Comment ${outside} is not in the frame "${scoped.name}"`);
      }
      return run(name, TAKES_FRAME.has(name) ? { ...args, frame } : args);
    }
  };
}
