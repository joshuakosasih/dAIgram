import { CHAR_EM } from './layout-check.js';
import { choosePrefix, DEFAULT_COLOR, intent, PALETTE, sizeNode } from './diagram-layout.js';
import type { DiagramElement, DiagramSpec, LaidOutDiagram } from './diagram-layout.js';

// Participants across the top, each with a lifeline that is a thin tall shape. A message joins a port, a patch of the lifeline at its
// own height: the editor aims a plain arrow bound to a tall shape at its middle, and routes an elbow arrow out of its top.

// Excalidraw draws a bound label at its own size, wider than the fontSize alone suggests.
const LABEL_FONT = 20;
const LABEL = 14;
const LIFELINE = 10;
const PORT = 8;
const GAP = 40;
const FIRST = 50;
const STEP = 60;
const TAIL = 40;

/** Draws the nodes as participants and the edges, in the order given, as the messages between them. */
export function layoutSequence(spec: DiagramSpec, taken: ReadonlySet<string> = new Set()): LaidOutDiagram {
  const warnings: string[] = [];
  const seen = new Set<string>();
  const participants = spec.nodes.filter(node => {
    if (seen.has(node.id)) { warnings.push(`Participant "${node.id}" is listed twice; the first one is used`); return false; }
    seen.add(node.id);
    return true;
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
  // A participant id has no colon, so none of these can be another participant's id.
  const wanted = [
    ...participants.flatMap(p => [p.id, `${p.id}:lifeline`, `${p.id}:lane`]),
    ...messages.flatMap((m, i) => [`message:${i + 1}`, `${m.from}:port-${i * 2 + 1}`, `${m.to}:port-${i * 2 + 2}`])
  ];
  const prefix = choosePrefix(wanted, taken, spec.idPrefix, warnings);

  const sized = participants.map(p => sizeNode({ ...p, kind: 'box' }, prefix));
  const column = new Map(participants.map((p, i) => [p.id, i]));
  const gaps = sized.slice(1).map((s, i) => sized[i]!.width / 2 + s.width / 2 + GAP);
  // A message that spans several lifelines needs room for its label across all of them.
  const spans = messages.map(m => [Math.min(column.get(m.from)!, column.get(m.to)!), Math.max(column.get(m.from)!, column.get(m.to)!), m.label] as const);
  for (const [from, to, label] of [...spans].sort((a, b) => a[1] - a[0] - (b[1] - b[0]))) {
    const need = Math.ceil((label ?? '').length * LABEL_FONT * CHAR_EM) + 2 * GAP;
    const have = gaps.slice(from, to).reduce((sum, g) => sum + g, 0);
    if (have < need) gaps[to - 1] = gaps[to - 1]! + (need - have);
  }
  const centers: number[] = [];
  sized.forEach((s, i) => centers.push(i === 0 ? s.width / 2 : centers[i - 1]! + gaps[i - 1]!));

  const headerHeight = Math.max(...sized.map(s => s.height));
  const messageY = (i: number): number => headerHeight + FIRST + i * STEP;
  const lifelineEnd = messageY(Math.max(0, messages.length - 1)) + TAIL;

  const elements: DiagramElement[] = [];
  const shapes: Record<string, string> = {};
  const portOf: DiagramElement[][] = participants.map(() => []);
  const arrows: DiagramElement[] = [];

  messages.forEach((m, i) => {
    const [a, b] = [column.get(m.from)!, column.get(m.to)!];
    const y = messageY(i);
    const id = `${prefix}message:${i + 1}`;
    const ports = [a, b].map((at, end) => {
      const color = PALETTE[participants[at]!.color ?? DEFAULT_COLOR.box];
      const port: DiagramElement = { id: `${prefix}${participants[at]!.id}:port-${i * 2 + end + 1}`, type: 'rectangle', x: centers[at]! - LIFELINE / 2, y: y - PORT / 2, width: LIFELINE, height: PORT, strokeColor: 'transparent', backgroundColor: color.fill, fillStyle: 'solid', roughness: 0, groupIds: [`${prefix}${participants[at]!.id}:lane`], boundElements: [{ type: 'arrow', id }], ...intent({ id: participants[at]!.id, part: 'port' }) };
      portOf[at]!.push(port);
      return port;
    });
    const rightwards = centers[a]! < centers[b]!;
    const startX = centers[a]! + (rightwards ? LIFELINE / 2 : -LIFELINE / 2);
    const endX = centers[b]! + (rightwards ? -LIFELINE / 2 : LIFELINE / 2);
    arrows.push({
      id, type: 'arrow', x: startX, y, width: Math.abs(endX - startX), height: 0, points: [[0, 0], [endX - startX, 0]], endArrowhead: 'arrow', roughness: 0,
      startBinding: { elementId: ports[0]!.id, focus: 0, gap: 0 }, endBinding: { elementId: ports[1]!.id, focus: 0, gap: 0 },
      ...(m.label ? { text: m.label, fontSize: LABEL } : {}),
      ...(m.style && m.style !== 'solid' ? { strokeStyle: m.style } : {}),
      ...(m.evidence ? { customData: { evidence: m.evidence } } : {})
    });
  });

  participants.forEach((p, i) => {
    const group = [`${prefix}${p.id}:lane`];
    const [header] = sized[i]!.build(centers[i]! - sized[i]!.width / 2, 0);
    const { customData } = intent({ id: p.id, kind: 'participant' });
    elements.push({ ...header!, groupIds: group, customData: { ...customData, ...(p.evidence ? { evidence: p.evidence } : {}) } });
    shapes[p.id] = header!.id as string;
    const color = PALETTE[p.color ?? DEFAULT_COLOR.box];
    // The ports go under the lifeline, so its outline runs unbroken over them.
    elements.push(...portOf[i]!);
    elements.push({ id: `${prefix}${p.id}:lifeline`, type: 'rectangle', x: centers[i]! - LIFELINE / 2, y: sized[i]!.height, width: LIFELINE, height: lifelineEnd - sized[i]!.height, strokeColor: color.stroke, backgroundColor: color.fill, fillStyle: 'solid', strokeStyle: 'dashed', roughness: 0, groupIds: group, ...intent({ id: p.id, part: 'lifeline' }) });
  });

  return { warnings, idPrefix: prefix, elements: [...elements, ...arrows], shapes, width: Math.ceil(centers.at(-1)! + sized.at(-1)!.width / 2), height: lifelineEnd };
}

/** One participant alone, for the Library: its header and a lifeline, in one group. */
export function participantComponent(): DiagramElement[] {
  const { elements } = layoutSequence({ nodes: [{ id: 'participant', label: 'Participant' }] });
  return elements.map(e => (e.id === 'participant:lifeline' ? { ...e, height: 360 } : e));
}
