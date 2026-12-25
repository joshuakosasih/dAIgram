// Swimlanes: a lane for each group, stacked, and a column for each step of the flow, so that time runs left to right and
// who does a step is read off its row. The positions come back in the shape the layout engine answers in.

export interface LaneNode { id: string; x?: number; y?: number; width?: number; height?: number; children?: LaneNode[] }

const PAD = 24;
const STACK = 30;

/** How many steps into the flow each node is: the longest way to it, an arrow that goes back round a loop not counting. */
export function ranks(ids: readonly string[], edges: ReadonlyArray<{ from: string; to: string }>): Map<string, number> {
  const next = new Map(ids.map(id => [id, edges.filter(e => e.from === id && e.to !== id).map(e => e.to)]));
  const state = new Map<string, 'open' | 'done'>();
  const order: string[] = [];
  const forward = new Map(ids.map(id => [id, [] as string[]]));
  const visit = (id: string): void => {
    state.set(id, 'open');
    for (const to of next.get(id)!) {
      if (state.get(to) === 'open') continue;
      forward.get(id)!.push(to);
      if (!state.has(to)) visit(to);
    }
    state.set(id, 'done');
    order.unshift(id);
  };
  // The nodes nothing points at are where the flow starts.
  for (const id of [...ids.filter(id => !edges.some(e => e.to === id && e.from !== id)), ...ids]) if (!state.has(id)) visit(id);
  const rank = new Map(ids.map(id => [id, 0]));
  for (const id of order) for (const to of forward.get(id)!) rank.set(to, Math.max(rank.get(to)!, rank.get(id)! + 1));
  return rank;
}

export function swimlanes(
  lanes: ReadonlyArray<{ id: string; nodes: string[] }>,
  size: (id: string) => { width: number; height: number },
  edges: ReadonlyArray<{ from: string; to: string }>,
  { gap, head }: { gap: number; head: number }
): LaneNode {
  const ids = lanes.flatMap(lane => lane.nodes);
  // An edge to a lane itself says nothing about which step comes after which.
  const rank = ranks(ids, edges.filter(e => ids.includes(e.from) && ids.includes(e.to)));
  const columns = Array.from({ length: Math.max(0, ...rank.values()) + 1 }, (_, c) => Math.max(...ids.filter(id => rank.get(id) === c).map(id => size(id).width)));
  const left = columns.map((_, c) => head + columns.slice(0, c).reduce((sum, w) => sum + w + gap, 0));
  const width = left.at(-1)! + columns.at(-1)! + PAD;
  let y = 0;
  const children = lanes.map((lane): LaneNode => {
    const stacks = columns.map((_, c) => lane.nodes.filter(id => rank.get(id) === c));
    const tall = (stack: string[]): number => stack.reduce((sum, id) => sum + size(id).height + STACK, -STACK);
    const height = Math.max(...stacks.map(tall)) + 2 * PAD;
    // Each column is centred in its lane, so a flow that stays in a lane runs straight.
    const placed = stacks.flatMap((stack, c) => {
      let at = (height - tall(stack)) / 2;
      return stack.map(id => {
        const { width: w, height: h } = size(id);
        const node = { id, x: left[c]! + (columns[c]! - w) / 2, y: at, width: w, height: h };
        at += h + STACK;
        return node;
      });
    });
    const out = { id: lane.id, x: 0, y, width, height, children: placed };
    y += height;
    return out;
  });
  return { id: 'root', children, width, height: y };
}
