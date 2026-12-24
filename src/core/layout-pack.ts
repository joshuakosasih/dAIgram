// With elk.hierarchyHandling INCLUDE_CHILDREN, groups or none, ELK does not pack what is not joined: thirty tables with no arrows
// make one long row. So each connected piece is laid out on its own, and the pieces are wrapped into rows of a screen-like shape.

export interface LayoutNode { minWidth?: number; id: string; x?: number; y?: number; width?: number; height?: number; children?: LayoutNode[]; layoutOptions?: Record<string, string> }
export interface LayoutEdge { id: string; sources: string[]; targets: string[] }
type Run = (children: LayoutNode[], edges: LayoutEdge[]) => Promise<LayoutNode>;
export interface Padding { top: number; side: number; bottom: number }

// The engine's own margin round a graph.
const MARGIN = 12;
const ASPECT = 1.6;

// The nodes joined by edges, directly or not; a group counts as one node, whichever of its members an edge reaches.
function piecesOf(children: LayoutNode[], edges: LayoutEdge[]): Array<{ children: LayoutNode[]; edges: LayoutEdge[] }> {
  const under = (node: LayoutNode): LayoutNode[] => [node, ...(node.children ?? []).flatMap(under)];
  const owner = new Map(children.flatMap(child => under(child).map(node => [node.id, child.id] as const)));
  const parent = new Map(children.map(child => [child.id, child.id]));
  const find = (id: string): string => (parent.get(id) === id ? id : find(parent.get(id)!));
  for (const edge of edges) parent.set(find(owner.get(edge.sources[0]!)!), find(owner.get(edge.targets[0]!)!));
  const pieces = new Map<string, { children: LayoutNode[]; edges: LayoutEdge[] }>();
  for (const child of children) {
    const root = find(child.id);
    if (!pieces.has(root)) pieces.set(root, { children: [], edges: [] });
    pieces.get(root)!.children.push(child);
  }
  for (const edge of edges) pieces.get(find(owner.get(edge.sources[0]!)!))!.edges.push(edge);
  return [...pieces.values()];
}

// Puts boxes in rows, left to right, at the row width that brings the whole nearest to the wanted shape.
function wrap(sizes: Array<{ width: number; height: number }>, gap: number): Array<{ x: number; y: number }> {
  const rows = (limit: number): { at: Array<{ x: number; y: number }>; off: number } => {
    let [x, y, tall, wide] = [0, 0, 0, 0];
    const at = sizes.map(({ width, height }) => {
      if (x > 0 && x + width > limit) [x, y, tall] = [0, y + tall + gap, 0];
      const point = { x, y };
      wide = Math.max(wide, x + width);
      tall = Math.max(tall, height);
      x += width + gap;
      return point;
    });
    return { at, off: Math.abs(Math.log(wide / (y + tall) / ASPECT)) };
  };
  let sum = -gap;
  const widest = Math.max(...sizes.map(s => s.width));
  return sizes.map(s => rows(Math.max(widest, sum += s.width + gap))).reduce((best, next) => (next.off < best.off ? next : best)).at;
}

async function pack(children: LayoutNode[], edges: LayoutEdge[], run: Run, gap: number): Promise<LayoutNode> {
  const pieces = piecesOf(children, edges);
  if (pieces.length < 2) return run(children, edges);
  // The diagrams first, then the loose shapes, each in the order given.
  const alone = (piece: { children: LayoutNode[] }): boolean => piece.children.length === 1 && !piece.children[0]!.children;
  pieces.sort((a, b) => Number(alone(a)) - Number(alone(b)));
  const laid: LayoutNode[] = [];
  for (const piece of pieces) {
    const only = piece.children[0]!;
    // A shape on its own needs no engine run: placed here for speed.
    laid.push(alone(piece)
      ? { id: 'root', width: only.width! + 2 * MARGIN, height: only.height! + 2 * MARGIN, children: [{ ...only, x: MARGIN, y: MARGIN }] }
      : await run(piece.children, piece.edges));
  }
  const at = wrap(laid.map(g => ({ width: g.width! - 2 * MARGIN, height: g.height! - 2 * MARGIN })), gap);
  return {
    id: 'root',
    children: laid.flatMap((g, i) => g.children!.map(c => ({ ...c, x: at[i]!.x + c.x!, y: at[i]!.y + c.y! }))),
    width: Math.max(...laid.map((g, i) => at[i]!.x + g.width!)),
    height: Math.max(...laid.map((g, i) => at[i]!.y + g.height!))
  };
}

/** Lays out the graph with `run`, wrapping what is not joined, at the top and inside each group that no edge leaves. */
export async function layoutPacked(children: LayoutNode[], edges: LayoutEdge[], run: Run, gap: number, padding: Padding): Promise<LayoutNode> {
  const packed = new Map<string, LayoutNode[]>();
  const outer: LayoutNode[] = [];
  let rest = edges;
  for (const child of children) {
    const members = new Set((child.children ?? []).map(m => m.id));
    const touches = (edge: LayoutEdge): number => Number(members.has(edge.sources[0]!)) + Number(members.has(edge.targets[0]!));
    const inside = rest.filter(e => touches(e) === 2);
    // A group holding groups keeps what the engine makes of it.
    if (!child.children || child.children.some(m => m.children) || rest.some(e => touches(e) === 1) || piecesOf(child.children, inside).length < 2) { outer.push(child); continue; }
    const content = await pack(child.children, inside, run, gap);
    packed.set(child.id, content.children!.map(c => ({ ...c, x: c.x! - MARGIN + padding.side, y: c.y! - MARGIN + padding.top })));
    outer.push({ id: child.id, width: Math.max(child.minWidth ?? 0, content.width! - 2 * MARGIN + 2 * padding.side), height: content.height! - 2 * MARGIN + padding.top + padding.bottom });
    rest = rest.filter(e => !inside.includes(e));
  }
  const graph = await pack(outer, rest, run, gap);
  return { ...graph, children: graph.children?.map(c => (packed.has(c.id) ? { ...c, children: packed.get(c.id)! } : c)) };
}
