import type { ServerElement } from '../types.js';
import { centreIn, crowding, GROUP_PAD, ZONE_TITLE, type Box, type Changed } from './diagram-update.js';

// Room for tables that grow: what would be covered moves down or to the right, and nothing else moves.

/** `zone` as it must be to hold `inner` as well. Growing upwards leaves room for the title, which goes with the top edge. */
export function around(zone: Box, inner: Box): Box {
  const [x0, y0] = [Math.min(zone.x, inner.x - GROUP_PAD), inner.y - GROUP_PAD < zone.y ? Math.min(zone.y, inner.y - ZONE_TITLE) : zone.y];
  return { x: x0, y: y0, width: Math.max(zone.x + zone.width, inner.x + inner.width + GROUP_PAD) - x0, height: Math.max(zone.y + zone.height, inner.y + inner.height + GROUP_PAD) - y0 };
}

/** How far along the axis each shape goes to stay clear of what grew before it: as far as the far edge of that one moved. */
export function pushed(shapes: readonly Changed[], axis: 'x' | 'y'): number[] {
  const side = axis === 'x' ? 'width' : 'height';
  const end = (box: Box): number => box[axis] + box[side];
  const shifts = shapes.map(() => 0);
  // In order along the axis, so whatever can push a shape has its own place already.
  const order = shapes.map((_, i) => i).sort((a, b) => shapes[a]!.was[axis] - shapes[b]!.was[axis]);
  for (const [at, i] of order.entries()) {
    const shape = shapes[i]!;
    for (const j of order.slice(0, at)) {
      const before = shapes[j]!;
      const now = { was: before.was, box: { ...before.box, [axis]: before.box[axis] + shifts[j]! } };
      const further = end(now.box) - end(before.was);
      if (further > shifts[i]! && end(before.was) <= shape.was[axis] + 1 && crowding(now, shape)) shifts[i] = further;
    }
  }
  return shifts;
}

export const isContainer = (e: ServerElement): boolean => !!(e.customData as { container?: unknown } | undefined)?.container;

const boxOf = (e: ServerElement): Box => ({ x: e.x, y: e.y, width: e.width ?? 0, height: e.height ?? 0 });
function boxRound(elements: readonly ServerElement[]): Box {
  const [x, y] = [Math.min(...elements.map(e => e.x)), Math.min(...elements.map(e => e.y))];
  return { x, y, width: Math.max(...elements.map(e => e.x + (e.width ?? 0))) - x, height: Math.max(...elements.map(e => e.y + (e.height ?? 0))) - y };
}

/** A group of shapes that moves as one, or a zone with what is in it. */
interface Unit extends Changed { elements: ServerElement[]; children: Unit[]; zone?: string }

export interface Growing { card: string; box: Box }

export type Shift = [x: number, y: number];

/**
 * How far right and down each element goes (those that stay are left out), and how large the zones then are. Each zone is settled
 * inside before it is placed among what is beside it, so one that grows pushes what is under it too. Lanes have a fixed
 * height: nothing in one moves.
 */
export function makeRoom(elements: readonly ServerElement[], zones: ReadonlyMap<string, Box>, lanes: ReadonlySet<string>, tables: readonly Growing[]): { shifts: Map<string, Shift>; sizes: Map<string, Box> } {
  const byId = new Map(elements.map(e => [e.id, e]));
  const inLane = (box: Box): boolean => [...lanes].some(id => centreIn(box, zones.get(id)!));
  // A shape's subtext goes with it. What is grouped moves as one, by the largest of its groups; where that group also holds a
  // table that grows, each smaller group moves by itself. A container's group does not count: its backdrop is a zone.
  const containers = new Set(elements.filter(isContainer).map(e => e.groupIds?.at(-1)));
  const groupsOf = (e: ServerElement): string[] => (e.groupIds ?? []).filter(g => !containers.has(g));
  const ownerOf = (e: ServerElement): ServerElement => byId.get(String((e.customData as { subtextOf?: unknown } | undefined)?.subtextOf)) ?? e;
  const holdsTable = new Set(tables.flatMap(t => groupsOf(byId.get(t.card)!).slice(1)));
  const keyOf = (e: ServerElement): string => {
    const of = ownerOf(e);
    const groups = groupsOf(of);
    const outer = groups.at(-1);
    return outer !== undefined && !holdsTable.has(outer) ? outer : groups[0] ?? of.id;
  };
  const groups = new Map<string, ServerElement[]>();
  for (const e of elements) {
    // Arrows follow the shapes, a bound text its container, and a frame grows by itself.
    if (e.type === 'arrow' || e.type === 'frame' || e.containerId || zones.has(e.id)) continue;
    groups.set(keyOf(e), [...(groups.get(keyOf(e)) ?? []), e]);
  }
  const grown = new Map(tables.map(t => [keyOf(byId.get(t.card)!), t]));
  const units: Unit[] = [...groups].map(([key, held]) => {
    const table = grown.get(key);
    const was = table ? boxOf(byId.get(table.card)!) : boxRound(held);
    return { was, box: table ? table.box : was, elements: held, children: [] };
  });
  for (const [id, box] of zones) {
    if (!lanes.has(id)) units.push({ was: box, box, elements: [byId.get(id)!], children: [], zone: id });
  }
  // Each goes into the smallest zone that holds it.
  const roots = new Map<string | null, Unit[]>();
  const area = (u: Unit): number => u.was.width * u.was.height;
  for (const unit of units.filter(u => !inLane(u.was))) {
    const frame = unit.elements[0]!.frameId ?? null;
    const holder = units
      .filter(z => z.zone && z !== unit && (z.elements[0]!.frameId ?? null) === frame && centreIn(unit.was, z.was) && (!unit.zone || area(z) > area(unit)))
      .sort((a, b) => area(a) - area(b))[0];
    if (holder) holder.children.push(unit);
    else roots.set(frame, [...(roots.get(frame) ?? []), unit]);
  }

  const shifts = new Map<string, Shift>();
  const sizes = new Map<string, Box>();
  const move = (unit: Unit, dx: number, dy: number): void => {
    for (const e of unit.elements) {
      const [x, y] = shifts.get(e.id) ?? [0, 0];
      shifts.set(e.id, [x + dx, y + dy]);
    }
    const size = unit.zone ? sizes.get(unit.zone) : undefined;
    if (size) sizes.set(unit.zone!, { ...size, x: size.x + dx, y: size.y + dy });
    unit.children.forEach(child => move(child, dx, dy));
  };
  const settle = (beside: Unit[]): void => {
    for (const unit of beside.filter(u => u.zone)) {
      settle(unit.children);
      for (const child of unit.children) {
        const moved = child.box.x !== child.was.x || child.box.y !== child.was.y || child.box.width !== child.was.width || child.box.height !== child.was.height;
        if (moved) unit.box = around(unit.box, child.box);
      }
      if (unit.box !== unit.was) sizes.set(unit.zone!, unit.box);
    }
    for (const axis of ['y', 'x'] as const) {
      pushed(beside, axis).forEach((by, i) => {
        if (!by) return;
        const unit = beside[i]!;
        move(unit, axis === 'x' ? by : 0, axis === 'y' ? by : 0);
        unit.box = { ...unit.box, [axis]: unit.box[axis] + by };
      });
    }
  };
  roots.forEach(settle);
  return { shifts, sizes };
}
