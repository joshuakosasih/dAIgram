import type { ServerElement } from '../types.js';
import { rowId, sizeNode, type DiagramRow } from './diagram-layout.js';
import type { ExtractedNode } from './diagram-extract.js';
import type { Box } from './diagram-update.js';
import { arrowEnds } from './layout-check.js';

// The columns of a table already on the canvas: what to write so its rows are the ones given, the table staying where it is.

const STYLE = ['strokeColor', 'backgroundColor', 'fillStyle', 'strokeStyle', 'strokeWidth', 'roughness', 'roundness', 'opacity', 'fontSize', 'fontFamily'] as const;

export interface TablePlan {
  /** Geometry and text of what stays: the card, the title bar, and each row kept (its arrows stay joined to it). */
  moved: Array<{ id: string; box: Box; text?: string }>;
  created: Array<Record<string, unknown> & { type: string }>;
  removed: string[];
  columns: Record<string, string>;
  box: Box;
  added: string[];
  dropped: string[];
  retyped: string[];
}

const textIn = (all: readonly ServerElement[], shape: ServerElement): string =>
  String(all.find(e => e.type === 'text' && e.containerId === shape.id)?.text ?? (shape as { label?: { text?: string } }).label?.text ?? shape.text ?? '');
const words = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** A straight or curved arrow with the ends joined to changed shapes moved along; undefined when none has to move. */
export function followShapes(arrow: ServerElement, changed: (id: string) => { was: Box; now: Box } | undefined): { x: number; y: number; points: number[][]; width: number; height: number } | undefined {
  const points = (arrow as { points?: Array<[number, number]> }).points;
  if (!points?.length) return undefined;
  const at: Array<[number, number]> = points.map(([x, y]) => [arrow.x + x, arrow.y + y]);
  let moved = false;
  arrowEnds(arrow).forEach((id, i) => {
    const shapes = id ? changed(id) : undefined;
    if (!shapes) return;
    const { was, now } = shapes;
    const point = at[i === 0 ? 0 : at.length - 1]!;
    // Each coordinate goes with the side of the shape it is nearer to.
    const dx = point[0] > was.x + was.width / 2 ? now.x + now.width - was.x - was.width : now.x - was.x;
    const dy = point[1] > was.y + was.height / 2 ? now.y + now.height - was.y - was.height : now.y - was.y;
    // A table that lost many rows can leave the edge the end went by: an end on the side stays on it.
    const onSide = point[1] >= was.y && point[1] <= was.y + was.height;
    const y = onSide ? Math.min(Math.max(point[1] + dy, now.y), now.y + now.height) : point[1] + dy;
    if (dx || y !== point[1]) moved = true;
    point[0] += dx;
    point[1] = y;
  });
  if (!moved) return undefined;
  const [x, y] = at[0]!;
  const next = at.map(p => [p[0] - x, p[1] - y]);
  const span = (axis: 0 | 1): number => Math.max(...next.map(p => p[axis]!)) - Math.min(...next.map(p => p[axis]!));
  return { x, y, points: next, width: span(0), height: span(1) };
}

/** The whole table, moved sideways. */
export function shiftTable(plan: TablePlan, dx: number): void {
  // The card, the title bar, the kept rows and `box` can share one object, so each gets its own.
  for (const moved of plan.moved) moved.box = { ...moved.box, x: moved.box.x + dx };
  for (const row of plan.created) row.x = Number(row.x) + dx;
  plan.box = { ...plan.box, x: plan.box.x + dx };
}

export function planRows(all: readonly ServerElement[], node: ExtractedNode, rows: DiagramRow[], label: string, taken: Set<string>): TablePlan {
  const card = all.find(e => e.id === node.element)!;
  const header = all.find(e => e.id === node.parts?.header);
  const lane = card.groupIds?.[0];
  if (node.kind !== 'table' || !header || !lane) throw new Error(`"${node.label || node.id}" is not a table drawn with its columns, so its rows cannot be changed`);
  const columnOf = (e: ServerElement): string => String((e.customData?.intent as { column?: string } | undefined)?.column ?? '');
  const old = all.filter(e => e.groupIds?.[0] === lane && (e.customData?.intent as { part?: string } | undefined)?.part === 'row').sort((a, b) => a.y - b.y);
  // A copy of a table keeps the original's intent id, which is what says a row is one of its own.
  const intentId = String((card.customData?.intent as { id?: string } | undefined)?.id ?? node.id);
  // Drawn afresh in the same place, for each row's text and the width they need.
  const drawn = sizeNode({ id: intentId, kind: 'table', label, rows }, '', { header: header.id, body: `${intentId}-body` }).build(card.x, card.y);
  const fresh = drawn.slice(2);
  const width = Math.max(card.width ?? 0, Number(drawn[0]!.width));
  const height = Number(old[0]?.height ?? fresh[0]?.height ?? 0);
  const top = header.y + (header.height ?? 0);
  const box = { x: card.x, y: card.y, width, height: (header.height ?? 0) + rows.length * height };

  const free = [...old];
  const plan: TablePlan = { moved: [{ id: card.id, box }, { id: header.id, box: { x: header.x, y: header.y, width, height: header.height ?? 0 } }], created: [], removed: [], columns: {}, box, added: [], dropped: [], retyped: [] };
  const like = old[0] as (ServerElement & Record<string, unknown>) | undefined;
  rows.forEach((row, i) => {
    const made = fresh[i] as unknown as Record<string, unknown> & { label: { text: string } };
    const at = { x: card.x, y: top + i * height, width, height };
    const found = free.findIndex(e => columnOf(e) === row.name);
    let id: string;
    if (found >= 0) {
      const [kept] = free.splice(found, 1);
      id = kept!.id;
      // The padding that lines the rows up changes with the other names, so only the words say whether the column did.
      if (words(textIn(all, kept!)) !== words(made.label.text)) plan.retyped.push(row.name);
      plan.moved.push({ id, box: at, text: made.label.text });
    } else {
      let n = 0;
      while (taken.has(rowId(card.id, n))) n++;
      id = rowId(card.id, n);
      taken.add(id);
      const style = like ? Object.fromEntries(STYLE.filter(key => like[key] !== undefined).map(key => [key, like[key]])) : {};
      plan.created.push({ ...made, type: 'rectangle', ...style, ...at, id, groupIds: card.groupIds, ...(card.frameId ? { frameId: card.frameId } : {}) });
      plan.added.push(row.name);
    }
    plan.columns[row.name] ??= id;
  });
  plan.removed = free.map(e => e.id);
  plan.dropped = free.map(columnOf);
  return plan;
}
