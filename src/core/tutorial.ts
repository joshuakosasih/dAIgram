import type { CanvasComment } from '../types.js';
import { layoutDiagram } from './diagram-layout.js';
import type { DiagramSpec } from './diagram-layout.js';
import { linkTo } from './links.js';
import { prepareElement } from './normalize.js';

type Spec = Record<string, unknown> & { type: string; x: number; y: number };

const FRAME_W = 900;
const FRAME_H = 560;
const STEP = 1000;
const MUTED = '#868e96';

const frameNames = ['1. Welcome', '2. Draw', '3. Links', '4. Inside Checkout', '5. Comments', '6. Components', '7. Work with an AI'];
const frameId = (i: number): string => `tutorial-frame-${i + 1}`;

/** The scene of the tutorial canvas, built from the same parts the editor offers, and the comment pinned in it. */
export async function tutorialScene(now: string): Promise<{ elements: Spec[]; comments: CanvasComment[] }> {
  const elements: Spec[] = [];
  const frames = frameNames.map((name, i) => ({ id: frameId(i), name, x: i * STEP, y: 0 }));
  for (const f of frames) elements.push({ id: f.id, type: 'frame', name: f.name, x: f.x, y: f.y, width: FRAME_W, height: FRAME_H });
  const targets = new Map(frames.map(f => [f.name, f.id]));

  const at = (i: number) => frames[i]!;
  const text = (i: number, id: string, x: number, y: number, body: string, fontSize = 20, extra: Record<string, unknown> = {}): void => {
    elements.push({ id, type: 'text', x: at(i).x + x, y: at(i).y + y, text: body, fontSize, frameId: at(i).id, ...extra });
  };
  const shape = (i: number, type: string, id: string, x: number, y: number, width: number, height: number, label: string, extra: Record<string, unknown> = {}): void => {
    elements.push({ id, type, x: at(i).x + x, y: at(i).y + y, width, height, ...(label ? { label: { text: label } } : {}), frameId: at(i).id, backgroundColor: '#a5d8ff', fillStyle: 'solid', ...extra });
  };
  // A diagram drawn by the same layout the agent uses, placed in a frame.
  const diagram = async (i: number, x: number, y: number, spec: DiagramSpec): Promise<void> => {
    const laid = await layoutDiagram(spec, new Set(), targets);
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

  text(0, 'tutorial-title-1', 40, 32, 'Welcome to daigram', 36);
  text(0, 'tutorial-intro', 40, 100, 'A whiteboard where you and an AI agent draw on the same canvas.\nThis tutorial is a canvas like any other: change it, or delete it\nfrom the Canvases panel when you are done.', 22);
  text(0, 'tutorial-tabs', 40, 250, 'Each frame has a tab along the bottom.\nClick one, or use the green button.', 20, { strokeColor: MUTED });
  await diagram(0, 460, 250, {
    direction: 'right', spacing: 30, idPrefix: 'w-',
    nodes: [{ id: 'you', label: 'You', kind: 'person' }, { id: 'canvas', label: 'Canvas', color: 'green' }, { id: 'ai', label: 'AI agent', color: 'purple' }],
    edges: [{ from: 'you', to: 'canvas' }, { from: 'ai', to: 'canvas' }]
  });
  go(0, 1, 'Start the tour →', 'right');

  title(1, 'Draw', 'Pick a shape from the toolbar, or press its key. Double-click a shape\nto type its label.');
  shape(1, 'rectangle', 'tutorial-key-r', 60, 175, 140, 80, 'R');
  shape(1, 'diamond', 'tutorial-key-d', 250, 160, 140, 110, 'D', { backgroundColor: '#ffec99' });
  shape(1, 'ellipse', 'tutorial-key-o', 440, 175, 140, 80, 'O', { backgroundColor: '#b2f2bb' });
  shape(1, 'rectangle', 'tutorial-key-a', 630, 175, 140, 80, 'A  →', { backgroundColor: '#ffc9c9' });
  await diagram(1, 60, 330, { direction: 'right', idPrefix: 'd-', nodes: [{ id: 'client', label: 'Client' }, { id: 'server', label: 'Server', color: 'green' }], edges: [{ from: 'client', to: 'server' }] });
  text(1, 'tutorial-drag', 440, 330, '← Drag the Server: the arrow stays\nattached. Select anything and a card\nat the left offers its actions.', 18, { strokeColor: MUTED });
  go(1, 0, '← Welcome', 'left');
  go(1, 2, 'Links →', 'right');

  title(2, 'Links', 'Select a shape, then Copy link to this, or Set link to open another frame.\nCtrl+click (Cmd+click on a Mac) a linked shape to follow it.');
  await diagram(2, 60, 200, {
    direction: 'right', idPrefix: 'l-',
    nodes: [{ id: 'web', label: 'Web app' }, { id: 'checkout', label: 'Checkout', color: 'orange', link: '4. Inside Checkout' }, { id: 'db', label: 'Orders', kind: 'database' }],
    edges: [{ from: 'web', to: 'checkout' }, { from: 'checkout', to: 'db' }]
  });
  text(2, 'tutorial-try', 270, 360, '↑ Ctrl+click Checkout (Cmd on a Mac)', 20);
  go(2, 1, '← Draw', 'left');
  go(2, 4, 'Comments →', 'right');

  title(3, 'Inside Checkout', 'A link can open a frame of its own. Back (or Alt+Left) returns.');
  await diagram(3, 60, 180, {
    direction: 'right', idPrefix: 'c-',
    nodes: [{ id: 'cart', label: 'Cart' }, { id: 'pay', label: 'Payment', color: 'orange' }, { id: 'receipt', label: 'Receipt', color: 'green' }],
    edges: [{ from: 'cart', to: 'pay' }, { from: 'pay', to: 'receipt' }]
  });
  go(3, 2, '← Back to Links', 'left');

  title(4, 'Comments', 'Ctrl+right-click (Cmd+right-click on a Mac) anywhere to leave one.\nAn AI agent can read and answer them.');
  shape(4, 'rectangle', 'tutorial-commented', 120, 200, 300, 100, 'Pin a comment here', { backgroundColor: '#ffc9c9' });
  shape(4, 'rectangle', 'tutorial-try-comment', 520, 200, 300, 100, 'Try it: leave your own', { backgroundColor: 'transparent', strokeStyle: 'dashed' });
  text(4, 'tutorial-plain', 40, 360, 'A plain right-click opens the usual menu.', 20, { strokeColor: MUTED });
  go(4, 2, '← Links', 'left');
  go(4, 5, 'Components →', 'right');

  title(5, 'Components', 'The Library button (top right) holds these, and a table and a\nsequence participant. Click one to place it.');
  await diagram(5, 60, 150, {
    direction: 'right', idPrefix: 'k-',
    nodes: [
      { id: 'customer', label: 'Customer', kind: 'person' }, { id: 'net', label: 'Internet', kind: 'cloud' },
      { id: 'jobs', label: 'Jobs', kind: 'queue' }, { id: 'users', label: 'Users', kind: 'database' }
    ],
    edges: [{ from: 'customer', to: 'net' }, { from: 'net', to: 'jobs' }, { from: 'jobs', to: 'users' }]
  });
  shape(5, 'rectangle', 'tutorial-apollo', 60, 300, 220, 100, 'Apollo', { groupIds: ['tutorial-apollo-group'] });
  text(5, 'tutorial-apollo-sub', 60 + 110 - 20, 300 + 100 / 2 + 16, '{key}', 14, { groupIds: ['tutorial-apollo-group'], strokeColor: MUTED, customData: { subtextOf: 'tutorial-apollo' } });
  text(5, 'tutorial-subtext', 60, 410, 'Select a shape,\nthen Add subtext', 18, { strokeColor: MUTED });
  shape(5, 'rectangle', 'tutorial-stripe', 500, 295, 300, 100, '', { backgroundColor: '#ffc9c9' });
  elements.push({ id: 'tutorial-readable-bg', type: 'rectangle', x: at(5).x + 520, y: at(5).y + 315, width: 260, height: 60, backgroundColor: '#ffffff', fillStyle: 'solid', strokeColor: 'transparent', roughness: 0, roundness: { type: 3 }, boundElements: [{ type: 'text', id: 'tutorial-readable' }], customData: { textBackgroundOf: 'tutorial-readable' }, frameId: at(5).id });
  elements.push({ id: 'tutorial-readable', type: 'text', x: at(5).x + 550, y: at(5).y + 332, text: 'Readable on any colour', fontSize: 20, containerId: 'tutorial-readable-bg', textAlign: 'center', verticalAlign: 'middle', frameId: at(5).id });
  text(5, 'tutorial-background', 500, 410, 'Select a text, then\ntick Text background', 18, { strokeColor: MUTED });
  go(5, 4, '← Comments', 'left');
  go(5, 6, 'The AI →', 'right');

  title(6, 'Work with an AI', 'Chat (top right) opens a drawer: ask for a diagram or a change,\nand the agent draws it while you watch.');
  shape(6, 'rectangle', 'tutorial-ask', 60, 150, 300, 80, '"Draw a login flow"', { backgroundColor: '#d0bfff', roundness: { type: 3 } });
  await diagram(6, 560, 110, {
    direction: 'down', spacing: 30, idPrefix: 'a-',
    nodes: [{ id: 'form', label: 'Login form' }, { id: 'check', label: 'Check', kind: 'decision' }, { id: 'home', label: 'Home', color: 'green' }],
    edges: [{ from: 'form', to: 'check' }, { from: 'check', to: 'home', label: 'ok' }]
  });
  text(6, 'tutorial-agent-arrow', 400, 175, '→', 36, { strokeColor: MUTED });
  text(6, 'tutorial-cli', 60, 330, 'In a terminal:\ndaigram describe\ndaigram check\ndaigram screenshot', 20, { fontFamily: 3 });
  go(6, 5, '← Components', 'left');
  go(6, 0, 'Back to the start', 'right');

  const comment: CanvasComment = {
    id: 'tutorial-comment',
    number: 1,
    x: at(4).x + 420,
    y: at(4).y + 200,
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
