import { CHAR_EM } from './layout-check.js';
import { DEFAULT_COLOR, PALETTE, sizeNode } from './diagram-layout.js';
import type { DiagramElement, DiagramSpec, LaidOutDiagram } from './diagram-layout.js';

// Participants across the top, each with a dashed lifeline; every message is a horizontal arrow from a port on one lifeline to
// a port on another, so it stays attached when a participant is moved. Excalidraw arrows bind to shapes and not to lines,
// and a plain arrow bound to a tall shape runs at its middle, so each message gets its own small shape at its own height.

// Excalidraw draws a bound label at its own size, wider than the fontSize alone suggests.
const LABEL_ROOM = 20;
const LABEL = 14;
const PORT = 8;
const GAP = 40;
const FIRST = 50;
const STEP = 60;
const TAIL = 40;

const intent = (record: Record<string, string>) => ({ customData: { intent: record } });

/** Draws the nodes as participants and the edges, in the order given, as the messages between them. */
export function layoutSequence(spec: DiagramSpec, taken: ReadonlySet<string> = new Set()): LaidOutDiagram {
  const warnings: string[] = [];
  const participants = spec.nodes.filter((node, i) => {
    const repeated = spec.nodes.findIndex(other => other.id === node.id) !== i;
    if (repeated) warnings.push(`Participant "${node.id}" is listed twice; the first one is used`);
    return !repeated;
  });
  const known = new Set(participants.map(p => p.id));
  const messages = (spec.edges ?? []).filter(edge => {
    const missing = [edge.from, edge.to].find(end => !known.has(end));
    if (missing) { warnings.push(`A message from "${edge.from}" to "${edge.to}" was left out: "${missing}" is not a participant`); return false; }
    if (edge.from === edge.to) { warnings.push(`A message from "${edge.from}" to itself was left out`); return false; }
    return true;
  });
  if (spec.groups?.length) warnings.push('Groups are not drawn in a sequence diagram');

  // A participant id has no colon, so none of these can be another participant's id.
  const ids = (id: string, n: number): string[] => [id, `${id}:lifeline`, `${id}:lane`, ...Array.from({ length: n }, (_, i) => `${id}:port-${i + 1}`)];
  const wanted = [...participants.flatMap(p => ids(p.id, messages.length * 2)), ...messages.map((_, i) => `message:${i + 1}`)];
  let prefix = spec.idPrefix ?? '';
  if (wanted.some(id => taken.has(prefix + id))) {
    const base = prefix;
    for (let n = 2; wanted.some(id => taken.has(prefix + id)); n++) prefix = `${base}d${n}-`;
    warnings.push(`Some ids were already on the canvas, so "${prefix}" was put in front of every id`);
  }

  const sized = participants.map(p => sizeNode({ ...p, kind: 'box' }, prefix));
  const column = new Map(participants.map((p, i) => [p.id, i]));
  const gaps = sized.slice(1).map((s, i) => sized[i]!.width / 2 + s.width / 2 + GAP);
  // A message that spans several lifelines needs room for its label across all of them.
  const spans = messages.map(m => [Math.min(column.get(m.from)!, column.get(m.to)!), Math.max(column.get(m.from)!, column.get(m.to)!), m.label] as const);
  for (const [from, to, label] of [...spans].sort((a, b) => a[1] - a[0] - (b[1] - b[0]))) {
    const need = Math.ceil((label ?? '').length * LABEL_ROOM * CHAR_EM) + 2 * GAP;
    const have = gaps.slice(from, to).reduce((sum, g) => sum + g, 0);
    if (have < need) gaps[to - 1] = gaps[to - 1]! + (need - have);
  }
  const centers: number[] = [];
  sized.forEach((s, i) => centers.push(i === 0 ? s.width / 2 : centers[i - 1]! + gaps[i - 1]!));

  const headerHeight = Math.max(...sized.map(s => s.height));
  const lifelineEnd = headerHeight + FIRST + Math.max(0, messages.length - 1) * STEP + TAIL;
  const messageY = (i: number): number => headerHeight + FIRST + i * STEP;

  const elements: DiagramElement[] = [];
  const shapes: Record<string, string> = {};
  const portOf: DiagramElement[][] = participants.map(() => []);
  const arrows: DiagramElement[] = [];

  messages.forEach((m, i) => {
    const [a, b] = [column.get(m.from)!, column.get(m.to)!];
    const y = messageY(i);
    const ports = [a, b].map((at, end) => {
      const color = PALETTE[participants[at]!.color ?? DEFAULT_COLOR.box];
      const id = `${prefix}${participants[at]!.id}:port-${i * 2 + end + 1}`;
      const port: DiagramElement = { id, type: 'rectangle', x: centers[at]! - PORT / 2, y: y - PORT / 2, width: PORT, height: PORT, strokeColor: color.stroke, backgroundColor: color.stroke, fillStyle: 'solid', roughness: 0, groupIds: [`${prefix}${participants[at]!.id}:lane`], ...intent({ id: participants[at]!.id, part: 'port' }) };
      portOf[at]!.push(port);
      return port;
    });
    const rightwards = centers[a]! < centers[b]!;
    const startX = centers[a]! + (rightwards ? PORT / 2 : -PORT / 2);
    const endX = centers[b]! + (rightwards ? -PORT / 2 : PORT / 2);
    const id = `${prefix}message:${i + 1}`;
    ports[0]!.boundElements = [{ type: 'arrow', id }];
    ports[1]!.boundElements = [{ type: 'arrow', id }];
    arrows.push({
      id, type: 'arrow', x: startX, y, width: Math.abs(endX - startX), height: 0, points: [[0, 0], [endX - startX, 0]], endArrowhead: 'arrow', roughness: 0,
      startBinding: { elementId: ports[0]!.id, focus: 0, gap: 0 }, endBinding: { elementId: ports[1]!.id, focus: 0, gap: 0 },
      ...(m.label ? { text: m.label, fontSize: LABEL } : {}),
      ...(m.style && m.style !== 'solid' ? { strokeStyle: m.style } : {})
    });
  });

  participants.forEach((p, i) => {
    const group = [`${prefix}${p.id}:lane`];
    const [header] = sized[i]!.build(centers[i]! - sized[i]!.width / 2, 0);
    elements.push({ ...header!, groupIds: group, ...intent({ id: p.id, kind: 'participant' }) });
    shapes[p.id] = `${prefix}${p.id}`;
    const stroke = PALETTE[p.color ?? DEFAULT_COLOR.box].stroke;
    elements.push({ id: `${prefix}${p.id}:lifeline`, type: 'line', x: centers[i]!, y: sized[i]!.height, width: 0, height: lifelineEnd - sized[i]!.height, points: [[0, 0], [0, lifelineEnd - sized[i]!.height]], strokeColor: stroke, strokeStyle: 'dashed', roughness: 0, groupIds: group, ...intent({ id: p.id, part: 'lifeline' }) });
    elements.push(...portOf[i]!);
  });

  return { warnings, idPrefix: prefix, elements: [...elements, ...arrows], shapes, width: Math.ceil(centers.at(-1)! + sized.at(-1)!.width / 2), height: lifelineEnd };
}
