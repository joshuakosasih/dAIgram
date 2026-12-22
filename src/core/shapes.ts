// Shapes Excalidraw has no element for: a cylinder (a database), a horizontal one (a queue), a cloud and a person. Each is a
// few ordinary elements, so a person can still resize, recolour and move it. The label and the ends of the arrows a diagram
// draws sit on a see-through rectangle that has the shape's box (Excalidraw binds an arrow only to a rectangle, a diamond or
// an ellipse, not to a line); an arrow drawn by hand may bind to a lid or a head instead, which extract reads as the shape.
export const SHAPE_KINDS = ['database', 'queue', 'cloud', 'person'] as const;
export type ShapeKind = typeof SHAPE_KINDS[number];
export const isShapeKind = (kind: string): kind is ShapeKind => (SHAPE_KINDS as readonly string[]).includes(kind);

export interface ShapeSpec {
  /** The id of the shape's box, the element a label and arrows belong to. */
  id: string;
  kind: ShapeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  stroke: string;
  fill: string;
  /** The node the shape draws, for the Intent every piece carries (the id of a shape in the Library is its kind). */
  nodeId: string;
  fontSize: number;
}

type Point = [number, number];
/** What the layout draws: an element as loose properties, with at least its type and place. */
export interface ShapeElement { [key: string]: unknown; id?: string; type: string; x: number; y: number }

const LID = 26;
const HEAD = 46;
const FIGURE = 84;
// A person is as wide as a person is, whatever the label: a long label widens the box, not the body.
const BODY_W = 72;

/** The size of a shape that holds a label of this size. */
export function shapeSize(kind: ShapeKind, textW: number, textH: number): { width: number; height: number } {
  // The default box is 120 by 60: a cylinder is narrower and taller, a queue as wide, a cloud as wide and taller.
  if (kind === 'database') return { width: Math.max(100, Math.ceil(textW + 40)), height: Math.max(80, Math.ceil(textH + LID + 36)) };
  if (kind === 'queue') return { width: Math.max(120, Math.ceil(textW + LID + 40)), height: Math.max(60, Math.ceil(textH + 36)) };
  if (kind === 'cloud') return { width: Math.max(120, Math.ceil(textW / 0.7 + 20)), height: Math.max(80, Math.ceil(textH / 0.4 + 20)) };
  return { width: Math.max(80, Math.ceil(textW + 16)), height: FIGURE + Math.ceil(textH) + 12 };
}

const arc = (cx: number, cy: number, rx: number, ry: number, from: number, to: number, steps = 18): Point[] =>
  Array.from({ length: steps + 1 }, (_, i) => {
    const t = from + ((to - from) * i) / steps;
    return [cx + rx * Math.cos(t), cy + ry * Math.sin(t)];
  });

// A cloud is the outline of a few overlapping circles, in a unit square: the points of each circle that no other one covers,
// taken in order around the middle.
const CLOUD: ReadonlyArray<readonly [number, number, number]> = [[0.24, 0.62, 0.2], [0.4, 0.4, 0.25], [0.67, 0.38, 0.22], [0.8, 0.64, 0.19], [0.5, 0.7, 0.22]];
const CLOUD_OUTLINE: Point[] = (() => {
  const points: Point[] = [];
  CLOUD.forEach(([cx, cy, r], i) => {
    for (let degrees = 0; degrees < 360; degrees += 4) {
      const [x, y] = [cx + r * Math.cos((degrees * Math.PI) / 180), cy + r * Math.sin((degrees * Math.PI) / 180)];
      if (!CLOUD.some(([ox, oy, or], j) => j !== i && Math.hypot(x - ox, y - oy) < or - 1e-9)) points.push([x, y]);
    }
  });
  const [mx, my] = [0.5, 0.55];
  points.sort((a, b) => Math.atan2(a[1] - my, a[0] - mx) - Math.atan2(b[1] - my, b[0] - mx));
  // Stretched to fill the unit square, so the outline touches the box on every side.
  const [x0, x1] = [Math.min(...points.map(p => p[0])), Math.max(...points.map(p => p[0]))];
  const [y0, y1] = [Math.min(...points.map(p => p[1])), Math.max(...points.map(p => p[1]))];
  return points.map(([px, py]): Point => [(px - x0) / (x1 - x0), (py - y0) / (y1 - y0)]);
})();

/** How far a database's lid reaches down, or a queue's end across. frontend/src/utils/shapeLabels.ts: keep in step. */
export const lidSize = (kind: 'database' | 'queue', width: number, height: number): number =>
  kind === 'database' ? Math.min(LID, height / 3) : Math.min(LID + 2, width / 3);

export function shapeElements(s: ShapeSpec): ShapeElement[] {
  const { x, y, width: w, height: h } = s;
  const paint = { strokeColor: s.stroke, backgroundColor: s.fill, fillStyle: 'solid', roughness: 0 };
  // The pieces are grouped, so they move together; the first group id is the shape's own, which extract matches them on.
  const lane = { groupIds: [`${s.id}:shape`] };
  const intent = (record: Record<string, string>) => ({ customData: { intent: record } });
  const part = { fontSize: s.fontSize, ...lane, ...intent({ id: s.nodeId, part: 'shape' }) };
  const line = (id: string, points: Point[]): ShapeElement => {
    const [minX, minY] = [Math.min(...points.map(p => p[0])), Math.min(...points.map(p => p[1]))];
    const rel = points.map(([px, py]): Point => [px - minX, py - minY]);
    const closed: Point[] = [...rel, rel[0]!];
    return { ...paint, ...part, id, type: 'line', x: x + minX, y: y + minY, width: Math.max(...rel.map(p => p[0])), height: Math.max(...rel.map(p => p[1])), points: closed };
  };
  const ellipse = (id: string, ex: number, ey: number, ew: number, eh: number): ShapeElement =>
    ({ ...paint, ...part, id, type: 'ellipse', x: x + ex, y: y + ey, width: ew, height: eh });
  // Seen through: no stroke, no fill, but still a rectangle for the label and the arrows.
  const box = (verticalAlign = 'middle'): ShapeElement =>
    ({ fontSize: s.fontSize, ...lane, ...intent({ id: s.nodeId, kind: s.kind }), id: s.id, type: 'rectangle', x, y, width: w, height: h, label: { text: s.label, strokeColor: s.stroke, verticalAlign }, strokeColor: 'transparent', backgroundColor: 'transparent' });

  if (s.kind === 'database') {
    const e = lidSize('database', w, h);
    const body: Point[] = [[0, e / 2], [0, h - e / 2], ...arc(w / 2, h - e / 2, w / 2, e / 2, Math.PI, 0), [w, e / 2]];
    return [line(`${s.id}:body`, body), ellipse(`${s.id}:lid`, 0, 0, w, e), box()];
  }
  if (s.kind === 'queue') {
    const e = lidSize('queue', w, h);
    const body: Point[] = [[e / 2, 0], [w - e / 2, 0], ...arc(w - e / 2, h / 2, e / 2, h / 2, -Math.PI / 2, Math.PI / 2), [e / 2, h]];
    return [line(`${s.id}:body`, body), ellipse(`${s.id}:end`, 0, 0, e, h), box()];
  }
  if (s.kind === 'cloud') return [line(`${s.id}:outline`, CLOUD_OUTLINE.map(([px, py]): Point => [px * w, py * h])), box()];
  const [shoulders, bottom] = [HEAD + 4, FIGURE];
  const torso = arc(w / 2, bottom, BODY_W / 2, bottom - shoulders, Math.PI, 2 * Math.PI, 20);
  return [ellipse(`${s.id}:head`, (w - HEAD) / 2, 0, HEAD, HEAD), line(`${s.id}:body`, torso), box('bottom')];
}
