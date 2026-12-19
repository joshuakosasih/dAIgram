import type { CanvasComment } from '../types.js';
import { layoutDiagram } from './diagram-layout.js';
import { layoutSequence } from './sequence-layout.js';
import type { DiagramSpec } from './diagram-layout.js';
import { linkTo } from './links.js';
import { prepareElement } from './normalize.js';

type Spec = Record<string, unknown> & { type: string; x: number; y: number };

const FRAME_W = 900;
const FRAME_H = 560;
const INSIDE_H = 720;
const STEP = 1000;
const MUTED = '#868e96';

const WELCOME = 0, LINKS = 1, INSIDE = 2, DRAW = 3, FRAMES = 4, COMMENTS = 5, COMPONENTS = 6, AI = 7;
const frameNames = ['1. Welcome', '2. Links', '3. Inside Checkout', '4. Draw', '5. Frames', '6. Comments', '7. Components', '8. Work with an AI'];
const frameId = (i: number): string => `tutorial-frame-${i + 1}`;

/** The scene of the tutorial canvas, built from the same parts the editor offers, and the comment pinned in it. */
export async function tutorialScene(now: string): Promise<{ elements: Spec[]; comments: CanvasComment[] }> {
  const elements: Spec[] = [];
  const frames = frameNames.map((name, i) => ({ id: frameId(i), name, x: i * STEP, y: 0 }));
  for (const f of frames) elements.push({ id: f.id, type: 'frame', name: f.name, x: f.x, y: f.y, width: FRAME_W, height: f.id === frameId(INSIDE) ? INSIDE_H : FRAME_H });
  const targets = new Map(frames.map(f => [f.name, f.id]));

  const at = (i: number) => frames[i]!;
  const text = (i: number, id: string, x: number, y: number, body: string, fontSize = 20, extra: Record<string, unknown> = {}): void => {
    elements.push({ id, type: 'text', x: at(i).x + x, y: at(i).y + y, text: body, fontSize, frameId: at(i).id, ...extra });
  };
  const shape = (i: number, type: string, id: string, x: number, y: number, width: number, height: number, label: string, extra: Record<string, unknown> = {}): void => {
    elements.push({ id, type, x: at(i).x + x, y: at(i).y + y, width, height, ...(label ? { label: { text: label } } : {}), frameId: at(i).id, backgroundColor: '#a5d8ff', fillStyle: 'solid', ...extra });
  };
  // An arrow on its own, drawn from (x, y) by (dx, dy), to point at something.
  const arrow = (i: number, id: string, x: number, y: number, dx: number, dy: number, extra: Record<string, unknown> = {}): void => {
    elements.push({ id, type: 'arrow', x: at(i).x + x, y: at(i).y + y, width: Math.abs(dx), height: Math.abs(dy), points: [[0, 0], [dx, dy]], endArrowhead: 'arrow', strokeColor: MUTED, frameId: at(i).id, ...extra });
  };
  // A diagram drawn by the same layout the agent uses, placed in a frame.
  const diagram = async (i: number, x: number, y: number, spec: DiagramSpec, sequence = false): Promise<void> => {
    const laid = sequence ? layoutSequence(spec) : await layoutDiagram(spec, new Set(), targets);
    // An arrow joined to shapes takes its place from its ends; anything else is moved.
    for (const e of laid.elements) {
      const placed = e.type === 'arrow' && e.startElementId ? e : { ...e, x: at(i).x + x + e.x, y: at(i).y + y + e.y };
      elements.push({ ...prepareElement(placed), frameId: at(i).id } as Spec);
    }
  };
  const title = (i: number, body: string, hint?: string): void => {
    text(i, `tutorial-title-${i + 1}`, 40, 32, body, 36);
    if (hint) text(i, `tutorial-hint-${i + 1}`, 40, 86, hint, 20, { strokeColor: MUTED });
  };
  const go = (i: number, to: number, label: string, side: 'left' | 'right'): void =>
    shape(i, 'rectangle', `tutorial-go-${i + 1}-${to + 1}`, side === 'left' ? 40 : 640, 490, 220, 46, label,
      { link: linkTo(frameId(to)), backgroundColor: side === 'left' ? '#e9ecef' : '#b2f2bb' });
  // A note that points up and to the right, at a button of the editor's top bar.
  const pointer = (i: number, id: string, body: string, y = 140): void => {
    text(i, `${id}-text`, 600, y, body, 18, { strokeColor: MUTED });
    arrow(i, `${id}-arrow`, 820, y - 10, 50, 40 - y);
  };

  text(WELCOME, 'tutorial-title-1', 40, 32, 'Welcome to daigram', 36);
  text(WELCOME, 'tutorial-intro', 40, 100, 'A whiteboard where you and an AI agent draw on the same canvas.\nThis tutorial is a canvas like any other: change it, or delete it\nfrom the Canvases panel when you are done.', 22);
  text(WELCOME, 'tutorial-frames', 40, 250, 'The frames are listed in the side panel,\nunder the Canvases button.', 20, { strokeColor: MUTED });
  await diagram(WELCOME, 460, 250, {
    direction: 'right', spacing: 30, idPrefix: 'w-',
    nodes: [{ id: 'you', label: 'You', kind: 'person' }, { id: 'canvas', label: 'Canvas', color: 'green' }, { id: 'ai', label: 'AI agent', color: 'purple' }],
    edges: [{ from: 'you', to: 'canvas' }, { from: 'ai', to: 'canvas' }]
  });
  text(WELCOME, 'tutorial-try', 275, 495, 'Ctrl+click on Windows /\nCmd+click on a Mac', 18, { strokeColor: MUTED });
  arrow(WELCOME, 'tutorial-try-arrow', 494, 515, 137, 1);
  go(WELCOME, LINKS, 'Start the tour →', 'right');

  title(LINKS, 'Links', 'You jumped here because of a link. A link can also open another website.');
  await diagram(LINKS, 40, 190, {
    direction: 'right', idPrefix: 'l-',
    nodes: [
      { id: 'user', label: 'User', kind: 'person' }, { id: 'web', label: 'Web app' },
      { id: 'checkout', label: 'Checkout', color: 'orange', link: '3. Inside Checkout' }, { id: 'google', label: 'Google', kind: 'cloud' },
      { id: 'db', label: 'Orders', kind: 'database' }
    ],
    edges: [{ from: 'user', to: 'web' }, { from: 'web', to: 'checkout' }, { from: 'web', to: 'google' }, { from: 'checkout', to: 'db' }]
  });
  const google = elements.find(e => e.id === 'l-google');
  if (google) google.link = 'https://www.google.com';
  text(LINKS, 'tutorial-follow', 40, 435, 'Click a shape\'s link icon, or Ctrl/Cmd + click the shape.', 18, { strokeColor: MUTED });
  go(LINKS, WELCOME, '← Welcome', 'left');
  go(LINKS, DRAW, 'Draw →', 'right');

  title(INSIDE, 'Inside Checkout', 'A link can open a frame of its own.');
  await diagram(INSIDE, 40, 130, {
    idPrefix: 'c-',
    nodes: [{ id: 'customer', label: 'Customer' }, { id: 'cart', label: 'Cart' }, { id: 'stock', label: 'Warehouse' }, { id: 'pay', label: 'Payment' }, { id: 'bank', label: 'Bank' }],
    edges: [
      { from: 'customer', to: 'cart', label: 'add item' }, { from: 'cart', to: 'stock', label: 'reserve' },
      { from: 'customer', to: 'pay', label: 'pay' }, { from: 'pay', to: 'bank', label: 'charge card' },
      { from: 'bank', to: 'pay', label: 'approved' }, { from: 'pay', to: 'customer', label: 'receipt' }
    ]
  }, true);
  text(INSIDE, 'tutorial-back', 60, 655, 'To go back: the Back button, or Alt/Option + ←', 18, { strokeColor: MUTED });
  arrow(INSIDE, 'tutorial-back-arrow', 50, 685, -30, 25);

  title(DRAW, 'Draw', 'Pick a shape from the toolbar, or press its key. Double-click a shape\nto type its label.');
  shape(DRAW, 'rectangle', 'tutorial-key-r', 60, 175, 140, 80, 'R');
  shape(DRAW, 'diamond', 'tutorial-key-d', 250, 160, 140, 110, 'D', { backgroundColor: '#ffec99' });
  shape(DRAW, 'ellipse', 'tutorial-key-o', 440, 175, 140, 80, 'O', { backgroundColor: '#b2f2bb' });
  text(DRAW, 'tutorial-key-a-label', 690, 179, 'A', 20);
  arrow(DRAW, 'tutorial-key-a', 630, 215, 140, 0, { strokeColor: '#1e1e1e', strokeWidth: 4 });
  await diagram(DRAW, 60, 330, { direction: 'right', idPrefix: 'd-', nodes: [{ id: 'client', label: 'Client' }, { id: 'server', label: 'Server', color: 'green' }], edges: [{ from: 'client', to: 'server' }] });
  text(DRAW, 'tutorial-drag', 440, 330, '← Drag the Server: the arrow stays\nattached. Select anything and the panel\nat the left offers more: a link, a subtext.', 18, { strokeColor: MUTED });
  go(DRAW, LINKS, '← Links', 'left');
  go(DRAW, FRAMES, 'Frames →', 'right');

  title(FRAMES, 'Frames', 'The frames are listed in the side panel at the left (the Canvases button).');
  text(FRAMES, 'tutorial-frames-add', 40, 130, '+ Frame, at the end of the list, adds one.\nDouble-click a frame there to rename it.', 20);
  for (const [n, x] of [[1, 80], [2, 340], [3, 600]] as const) shape(FRAMES, 'rectangle', `tutorial-frame-box-${n}`, x, 260, 200, 100, `Frame ${n}`, { backgroundColor: 'transparent', strokeStyle: 'dashed' });
  arrow(FRAMES, 'tutorial-frames-drag', 700, 245, -520, 0);
  text(FRAMES, 'tutorial-frames-drag-text', 350, 205, 'Drag a frame in the list to reorder it.', 18, { strokeColor: MUTED });
  text(FRAMES, 'tutorial-frames-more', 40, 395, 'Select some shapes, then Make frame from selection wraps them in a new frame.\nSettings (top bar) has Focus: it dims everything outside the current frame.', 18, { strokeColor: MUTED });
  go(FRAMES, DRAW, '← Draw', 'left');
  go(FRAMES, COMMENTS, 'Comments →', 'right');

  title(COMMENTS, 'Comments', 'Ctrl/Cmd + right-click anywhere to leave one.');
  shape(COMMENTS, 'rectangle', 'tutorial-commented', 120, 220, 300, 100, 'Pin a comment here', { backgroundColor: '#ffc9c9' });
  shape(COMMENTS, 'rectangle', 'tutorial-try-comment', 520, 220, 300, 100, 'Try it: leave your own', { backgroundColor: 'transparent', strokeStyle: 'dashed' });
  text(COMMENTS, 'tutorial-plain', 40, 380, 'A plain right-click opens the usual menu.\nAn AI agent can read and answer comments.', 18, { strokeColor: MUTED });
  pointer(COMMENTS, 'tutorial-comments-button', 'The Comments button\nlists them all');
  go(COMMENTS, FRAMES, '← Frames', 'left');
  go(COMMENTS, COMPONENTS, 'Components →', 'right');

  title(COMPONENTS, 'Components', 'Place these from the Library, then edit them.');
  await diagram(COMPONENTS, 60, 180, {
    direction: 'right', idPrefix: 'k-',
    nodes: [
      { id: 'customer', label: 'Customer', kind: 'person' }, { id: 'net', label: 'Internet', kind: 'cloud' },
      { id: 'jobs', label: 'Jobs', kind: 'queue' }, { id: 'users', label: 'Users', kind: 'database' }
    ],
    edges: [{ from: 'customer', to: 'net' }, { from: 'net', to: 'jobs' }, { from: 'jobs', to: 'users' }]
  });
  pointer(COMPONENTS, 'tutorial-library-button', 'The Library (also a table\nand a sequence participant)', 105);
  shape(COMPONENTS, 'rectangle', 'tutorial-apollo', 60, 335, 220, 100, 'Apollo');
  text(COMPONENTS, 'tutorial-apollo-sub', 60 + 110 - 20, 335 + 100 / 2 + 16, '{key}', 14, { strokeColor: MUTED, customData: { subtextOf: 'tutorial-apollo', at: [at(COMPONENTS).x + 170, at(COMPONENTS).y + 385] } });
  text(COMPONENTS, 'tutorial-subtext', 60, 445, 'Select a shape: type a Subtext', 18, { strokeColor: MUTED });
  arrow(COMPONENTS, 'tutorial-cross-1', 500, 361, 306, 30, { strokeColor: '#1e1e1e', strokeWidth: 2 });
  arrow(COMPONENTS, 'tutorial-cross-2', 810, 362, -319, 37, { strokeColor: '#1e1e1e', strokeWidth: 2 });
  elements.push({ id: 'tutorial-readable-bg', type: 'rectangle', x: at(COMPONENTS).x + 532, y: at(COMPONENTS).y + 364, width: 236, height: 33, backgroundColor: '#ffffff', fillStyle: 'solid', strokeColor: 'transparent', roughness: 0, roundness: { type: 3 }, boundElements: [{ type: 'text', id: 'tutorial-readable' }], customData: { textBackgroundOf: 'tutorial-readable' }, frameId: at(COMPONENTS).id });
  elements.push({ id: 'tutorial-readable', type: 'text', x: at(COMPONENTS).x + 538, y: at(COMPONENTS).y + 368, text: 'Readable on any colour', fontSize: 20, containerId: 'tutorial-readable-bg', textAlign: 'center', verticalAlign: 'middle', frameId: at(COMPONENTS).id });
  text(COMPONENTS, 'tutorial-background', 500, 420, 'Select a text: Text background', 18, { strokeColor: MUTED });
  go(COMPONENTS, COMMENTS, '← Comments', 'left');
  go(COMPONENTS, AI, 'The AI →', 'right');

  title(AI, 'Work with an AI', 'Ask for a diagram or a change, and watch it draw.');
  text(AI, 'tutorial-try-ask', 40, 150, 'Open Chat and try: "Draw a login flow"', 22);
  pointer(AI, 'tutorial-chat-button', 'The Chat button opens it', 105);
  go(AI, COMPONENTS, '← Components', 'left');
  go(AI, WELCOME, 'Back to the start', 'right');

  const comment: CanvasComment = {
    id: 'tutorial-comment',
    number: 1,
    x: at(COMMENTS).x + 420,
    y: at(COMMENTS).y + 220,
    anchorElementId: 'tutorial-commented',
    dx: 300,
    dy: 0,
    status: 'open',
    messages: [{ from: 'agent', text: 'Click the pin to open the thread: reply, resolve or reopen.', at: now }],
    createdAt: now,
    updatedAt: now
  };
  return { elements, comments: [comment] };
}
