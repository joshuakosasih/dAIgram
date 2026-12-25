import { CHAR_EM } from './layout-check.js';
import { choosePrefix, intent, PALETTE } from './diagram-layout.js';
import type { DiagramElement, DiagramNode, DiagramSpec, LaidOutDiagram } from './diagram-layout.js';

// A Gantt chart: a row for each task, its name on the left and a bar as long as it lasts on a time axis; a task of no days is a
// milestone. The axis records its first day and its scale, so the dates are read back from where the bars are.

export const DAY = 86_400_000;
export const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const FONT = 16;
const SMALL = 14;
const ROW = 44;
const BAR = 26;
const HEADER = 40;
// The chart is drawn about this wide, within what keeps a day visible and a week readable.
const CHART = 900;
const MIN_PPD = 3;
const MAX_PPD = 48;
const TICKS = [1, 7, 14, 28, 91, 364];
const LABEL_ROOM = 56;
const DROP = 12;
const MAX_SPAN = 3660;

export interface Task { node: DiagramNode; start: number; days: number }

/** When each task starts: the day given, or the day the last task it depends on has ended, or the first day of the chart. */
export function schedule(spec: DiagramSpec, warnings: string[]): Task[] {
  const nodes = [...new Map(spec.nodes.map(n => [n.id, n])).values()];
  if (nodes.length < spec.nodes.length) warnings.push('A task id is listed twice; the last one is used');
  const given = nodes.flatMap(n => (n.start ? [Date.parse(n.start)] : []));
  const first = given.length ? Math.min(...given) : Date.parse(isoDay(Date.now()));
  const done = new Map<string, Task>();
  const open = new Set<string>();
  const taskOf = (node: DiagramNode): Task => {
    const known = done.get(node.id);
    if (known) return known;
    open.add(node.id);
    const after = (spec.edges ?? []).filter(e => e.to === node.id).flatMap(e => {
      const from = nodes.find(n => n.id === e.from);
      if (!from) return [];
      if (from === node) { warnings.push(`"${node.id}" cannot depend on itself`); return []; }
      if (open.has(from.id)) { warnings.push(`"${node.id}" and "${from.id}" depend on each other`); return []; }
      const task = taskOf(from);
      return [task.start + task.days * DAY];
    });
    open.delete(node.id);
    const start = node.start ? Date.parse(node.start) : after.length ? Math.max(...after) : first;
    const task = { node, start, days: node.days ?? 1 };
    done.set(node.id, task);
    return task;
  };
  return nodes.map(taskOf);
}

export function layoutGantt(spec: DiagramSpec, taken: ReadonlySet<string> = new Set()): LaidOutDiagram {
  const warnings: string[] = [];
  const tasks = schedule(spec, warnings);
  const sectionOf = new Map<string, number>();
  const sectionIds = new Set<string>();
  const sections = (spec.groups ?? []).map((group, i) => {
    for (const member of group.nodes) {
      if (!tasks.some(t => t.node.id === member)) warnings.push(`Section "${group.label}" left out "${member}": it is not a task`);
      else if (sectionOf.has(member) && sectionOf.get(member) !== i) warnings.push(`"${member}" is in two sections; it stays in the first`);
      else sectionOf.set(member, i);
    }
    if (!group.nodes.some(member => sectionOf.get(member) === i)) warnings.push(`Section "${group.label}" has no tasks and was left out`);
    let id = group.id ?? `section-${i + 1}`;
    for (let n = 2; sectionIds.has(id); n++) id = `${group.id ?? `section-${i + 1}`}-${n}`;
    sectionIds.add(id);
    return { ...group, id };
  });
  // Tasks outside every section come first, then each section under its heading, all in the order given.
  const rows: Array<{ section: number } | Task> = [
    ...tasks.filter(t => !sectionOf.has(t.node.id)),
    ...sections.flatMap((_, i) => {
      const own = tasks.filter(t => sectionOf.get(t.node.id) === i);
      return own.length ? [{ section: i }, ...own] : [];
    })
  ];
  const known = new Set(tasks.map(t => t.node.id));
  const seen = new Set<string>();
  const edges = (spec.edges ?? []).filter(edge => {
    const key = JSON.stringify([edge.from, edge.to]);
    if (seen.has(key)) { warnings.push(`The dependency from "${edge.from}" to "${edge.to}" is listed twice; it is drawn once`); return false; }
    seen.add(key);
    const missing = [edge.from, edge.to].find(end => !known.has(end));
    if (missing) warnings.push(`A dependency from "${edge.from}" to "${edge.to}" was left out: "${missing}" is not a task`);
    return !missing && edge.from !== edge.to;
  });
  const wanted = ['gantt-axis', ...tasks.flatMap(t => [t.node.id, `${t.node.id}:name`]), ...sections.map(s => `${s.id}:section`)];
  const prefix = choosePrefix(wanted, taken, spec.idPrefix, warnings);

  const from = Math.min(...tasks.map(t => t.start));
  const to = Math.max(...tasks.map(t => t.start + Math.max(1, t.days) * DAY));
  const span = Math.round((to - from) / DAY);
  if (span > MAX_SPAN) throw new Error(`The chart would run from ${isoDay(from)} to ${isoDay(to)}, more than 10 years: check the start dates`);
  const ppd = Math.min(MAX_PPD, Math.max(MIN_PPD, Math.floor(CHART / span)));
  const step = TICKS.find(days => days * ppd >= LABEL_ROOM) ?? TICKS.at(-1)!;
  const names = [...tasks.map(t => (t.node.label ?? t.node.id).length), ...sections.map(s => s.label.length)];
  const left = Math.ceil(Math.max(...names) * FONT * CHAR_EM) + 32;
  const end = left + Math.ceil(span / step) * step * ppd;
  const height = HEADER + rows.length * ROW;
  const text = (id: string, x: number, y: number, value: string, size: number, color: string, record: Record<string, string>): DiagramElement =>
    ({ id, type: 'text', x, y, width: Math.ceil(value.length * size * CHAR_EM), height: Math.ceil(size * 1.25), text: value, fontSize: size, strokeColor: color, ...intent(record) });
  const rule = (id: string, x: number, y: number, dx: number, dy: number): DiagramElement =>
    ({ id, type: 'line', x, y, width: dx, height: dy, points: [[0, 0], [dx, dy]], strokeColor: '#ced4da', strokeWidth: 1, roughness: 0, ...intent({ part: 'grid' }) });

  const chart = `${prefix}gantt-axis`;
  const grid: DiagramElement[] = [
    { ...rule(chart, left, HEADER, end - left, 0), ...intent({ part: 'axis', chart, from: isoDay(from), ppd: String(ppd) }) }
  ];
  for (let day = 0; day * ppd <= end - left; day += step) {
    const x = left + day * ppd;
    grid.push(rule(`${prefix}gantt-grid-${day}`, x, HEADER, 0, height - HEADER));
    if (x < end) grid.push(text(`${prefix}gantt-tick-${day}`, x + 4, HEADER - 24, isoDay(from + day * DAY).slice(5), SMALL, '#868e96', { part: 'tick' }));
  }

  const bars = new Map<string, DiagramElement>();
  const labels: DiagramElement[] = [];
  const shapes: Record<string, string> = {};
  rows.forEach((row, i) => {
    const top = HEADER + i * ROW;
    if ('section' in row) {
      const section = sections[row.section]!;
      labels.push(text(`${prefix}${section.id}:section`, 0, top + 12, section.label, FONT, PALETTE[section.color ?? 'gray'].stroke, { part: 'section', group: section.id, chart }));
      return;
    }
    const { node, start, days } = row;
    const section = sectionOf.get(node.id);
    const color = PALETTE[node.color ?? (section === undefined ? undefined : sections[section]!.color) ?? (days ? 'blue' : 'orange')];
    const x = left + Math.round((start - from) / DAY) * ppd;
    const record = { id: node.id, chart, kind: days ? 'task' : 'milestone', ...(section === undefined ? {} : { section: sections[section]!.id }) };
    const look = { id: `${prefix}${node.id}`, strokeColor: color.stroke, backgroundColor: color.fill, fillStyle: 'solid', roughness: 0, ...intent(record), ...(node.evidence ? { customData: { intent: record, evidence: node.evidence } } : {}) };
    const bar: DiagramElement = days
      ? { ...look, type: 'rectangle', x, y: top + (ROW - BAR) / 2, width: days * ppd, height: BAR }
      : { ...look, type: 'diamond', x: x - BAR / 2, y: top + (ROW - BAR) / 2, width: BAR, height: BAR };
    bars.set(node.id, bar);
    shapes[node.id] = bar.id!;
    labels.push(text(`${prefix}${node.id}:name`, section === undefined ? 0 : 12, top + 12, node.label ?? node.id, FONT, '#1e1e1e', { part: 'name', id: node.id, chart }));
  });

  // Finish to start: along the row of the task depended on, then down or up into the one that waits for it.
  const arrows = edges.map((edge, i): DiagramElement => {
    const [a, b] = [bars.get(edge.from)!, bars.get(edge.to)!];
    const id = `${prefix}gantt-dependency-${i + 1}`;
    const box = (e: DiagramElement) => ({ x: e.x, y: e.y, w: e.width as number, h: e.height as number });
    const [p, q] = [box(a), box(b)];
    const below = q.y > p.y;
    const start = [p.x + p.w, p.y + p.h / 2] as const;
    const drop = Math.max(q.x + Math.min(DROP, q.w / 2), start[0] + DROP);
    const into = [drop, below ? q.y : q.y + q.h] as const;
    // A task that starts before the one it waits for has ended cannot be entered from above: it is entered from the left.
    let path: Array<readonly [number, number]> = drop <= q.x + q.w
      ? [start, [drop, start[1]], into]
      : [start, [start[0] + DROP, start[1]], [start[0] + DROP, q.y + (below ? -8 : q.h + 8)], [q.x - DROP, q.y + (below ? -8 : q.h + 8)], [q.x - DROP, q.y + q.h / 2], [q.x, q.y + q.h / 2]];
    // A bar in a row between, starting on the same day, would hide the drop and seem to be where the arrow comes from:
    // it then leaves from under the end of its own bar and enters the other from the left.
    const between = [...bars.values()].map(box).filter(r => (below ? r.y > p.y && r.y < q.y : r.y < p.y && r.y > q.y));
    const down = Math.min(p.x + p.w, q.x) - DROP;
    const tip = below ? p.y + p.h : p.y;
    const hides = (x: number) => between.some(r => x > r.x && x < r.x + r.w);
    if (hides(drop) && down >= p.x && !hides(down)) {
      const enter = [[down, q.y + q.h / 2], [q.x, q.y + q.h / 2]] as const;
      const jog = tip + (below ? 6 : -6);
      // A milestone is a diamond: it is left from its point, with a step aside where the other bar starts right under it.
      path = a.type === 'diamond' ? [[p.x + p.w / 2, tip], [p.x + p.w / 2, jog], [down, jog], ...enter] : [[down, tip], ...enter];
    }
    for (const bar of [a, b]) bar.boundElements = [...((bar.boundElements as unknown[]) ?? []), { type: 'arrow', id }];
    const [x0, y0] = path[0]!;
    const points = path.map(([x, y]) => [x - x0, y - y0]);
    return {
      id, type: 'arrow', x: x0, y: y0, points, width: Math.max(...points.map(v => Math.abs(v[0]!))), height: Math.max(...points.map(v => Math.abs(v[1]!))),
      startBinding: { elementId: a.id, focus: 0, gap: 0 }, endBinding: { elementId: b.id, focus: 0, gap: 0 },
      endArrowhead: 'arrow', strokeColor: '#495057', strokeWidth: 1, roughness: 0, roundness: null,
      ...(edge.label ? { text: edge.label, fontSize: SMALL } : {}), ...(edge.style && edge.style !== 'solid' ? { strokeStyle: edge.style } : {}),
      ...(edge.evidence ? { customData: { evidence: edge.evidence } } : {})
    };
  });

  return { warnings, idPrefix: prefix, elements: [...grid, ...labels, ...arrows, ...bars.values()], shapes, width: Math.ceil(end), height };
}
