import type { CanvasComment } from '../types.js';
import { linkTo } from './links.js';

type Spec = Record<string, unknown> & { type: string; x: number; y: number };

const FRAME_W = 900;
const FRAME_H = 560;
const STEP = 1000;
const MUTED = '#868e96';

const frameNames = ['1. Welcome', '2. Draw and edit', '3. Links and comments', '4. Components', '5. Work with an AI'];
const frameId = (i: number): string => `tutorial-frame-${i + 1}`;

const MODIFIER = 'Ctrl (Cmd on a Mac)';

/** The scene of the tutorial canvas, built from the same parts the editor offers, and the comment pinned in it. */
export function tutorialScene(now: string): { elements: Spec[]; comments: CanvasComment[] } {
  const elements: Spec[] = [];
  const frames = frameNames.map((name, i) => ({ id: frameId(i), name, x: i * STEP, y: 0 }));
  for (const f of frames) elements.push({ id: f.id, type: 'frame', name: f.name, x: f.x, y: f.y, width: FRAME_W, height: FRAME_H });

  const at = (i: number) => frames[i]!;
  const text = (i: number, id: string, x: number, y: number, body: string, fontSize = 20, extra: Record<string, unknown> = {}): void => {
    elements.push({ id, type: 'text', x: at(i).x + x, y: at(i).y + y, text: body, fontSize, frameId: at(i).id, ...extra });
  };
  const box = (i: number, id: string, x: number, y: number, width: number, height: number, label: string, extra: Record<string, unknown> = {}): void => {
    elements.push({ id, type: 'rectangle', x: at(i).x + x, y: at(i).y + y, width, height, label: { text: label }, frameId: at(i).id, backgroundColor: '#a5d8ff', fillStyle: 'solid', ...extra });
  };
  const title = (i: number, body: string): void => text(i, `tutorial-title-${i + 1}`, 40, 36, body, 32);
  const next = (i: number, to: number, label: string): void =>
    box(i, `tutorial-go-${i + 1}-${to + 1}`, 40 + (to < i ? 0 : 520), 470, 320, 56, label, { link: linkTo(frameId(to)), backgroundColor: to < i ? '#e9ecef' : '#b2f2bb' });

  title(0, 'Welcome to daigram');
  text(0, 'tutorial-intro', 40, 110, 'A whiteboard where you and an AI agent draw on the same canvas.\nThis tutorial is a canvas like any other: change it, or delete it\nfrom the Canvases panel when you are done.', 22);
  text(0, 'tutorial-tabs', 40, 250, 'Each frame has a tab along the bottom of the screen. Click one to go there.', 20);
  text(0, 'tutorial-jump', 40, 310, `A box with a link jumps when you hold ${MODIFIER} and click it.\nThe Back button, or Alt+Left, takes you back. Try the green box.`, 20);
  next(0, 1, 'Next: Draw and edit →');

  title(1, 'Draw and edit');
  text(1, 'tutorial-tools', 40, 100, 'Pick a shape from the toolbar, or press R (rectangle), D (diamond), O (ellipse),\nA (arrow) or T (text). Double-click a shape to type its label.', 20);
  box(1, 'tutorial-client', 60, 230, 200, 80, 'Client');
  box(1, 'tutorial-server', 500, 230, 200, 80, 'Server', { backgroundColor: '#b2f2bb' });
  elements.push({ id: 'tutorial-request', type: 'arrow', x: at(1).x + 260, y: at(1).y + 270, width: 240, height: 0, start: { id: 'tutorial-client' }, end: { id: 'tutorial-server' }, elbowed: true, frameId: at(1).id });
  text(1, 'tutorial-arrows', 40, 350, 'Draw an arrow from the edge of one shape to another. It stays attached:\ndrag the Server and the arrow follows.', 20);
  text(1, 'tutorial-select', 40, 420, 'Select anything and a small card appears at the left, with the actions\nfor that element: copy a link to it, set a link, add a subtext.', 20);
  next(1, 0, '← Welcome');
  next(1, 2, 'Next: Links and comments →');

  title(2, 'Links and comments');
  text(2, 'tutorial-links', 40, 100, `Links make a diagram you can drill into. Select a shape, then use\n"Copy link to this" to get its address, or "Set link" to make it open\nanother frame. Ctrl+click (Cmd+click on a Mac) a linked shape to follow it.`, 20);
  box(2, 'tutorial-linked', 60, 240, 300, 70, 'Linked: back to Welcome', { link: linkTo(frameId(0)), backgroundColor: '#ffec99' });
  text(2, 'tutorial-comments', 40, 350, `Ctrl+right-click (Cmd+right-click on a Mac) anywhere to leave a comment.\nA plain right-click opens the usual menu. Comments sit beside the picture,\nso they do not clutter it, and an AI agent can read and answer them.`, 20);
  box(2, 'tutorial-commented', 500, 240, 300, 70, 'A comment is pinned here', { backgroundColor: '#ffc9c9' });
  next(2, 1, '← Draw and edit');
  next(2, 3, 'Next: Components →');

  title(3, 'Components');
  text(3, 'tutorial-library', 40, 100, 'The Library button (top right) holds a database, queue, cloud, person, table\nand sequence participant. Click one to place it as a single group.', 20);
  box(3, 'tutorial-apollo', 60, 220, 220, 100, 'Apollo', { groupIds: ['tutorial-apollo-group'] });
  text(3, 'tutorial-apollo-sub', 60 + 110 - 20, 220 + 100 / 2 + 16, '{key}', 14, { groupIds: ['tutorial-apollo-group'], strokeColor: MUTED, customData: { subtextOf: 'tutorial-apollo' } });
  text(3, 'tutorial-subtext', 40, 340, 'A subtext is a smaller line under a label.\nSelect a shape and choose Add subtext.', 18);
  box(3, 'tutorial-stripe', 500, 215, 300, 100, '', { backgroundColor: '#ffc9c9', label: undefined });
  elements.push({ id: 'tutorial-readable-bg', type: 'rectangle', x: at(3).x + 520, y: at(3).y + 235, width: 260, height: 60, backgroundColor: '#ffffff', fillStyle: 'solid', strokeColor: 'transparent', roughness: 0, roundness: { type: 3 }, boundElements: [{ type: 'text', id: 'tutorial-readable' }], customData: { textBackgroundOf: 'tutorial-readable' }, frameId: at(3).id });
  elements.push({ id: 'tutorial-readable', type: 'text', x: at(3).x + 550, y: at(3).y + 252, text: 'Readable on any colour', fontSize: 20, containerId: 'tutorial-readable-bg', textAlign: 'center', verticalAlign: 'middle', frameId: at(3).id });
  text(3, 'tutorial-background', 500, 340, 'Select a text and tick Text background\nso it stays readable over other shapes.', 18);
  next(3, 2, '← Links and comments');
  next(3, 4, 'Next: Work with an AI →');

  title(4, 'Work with an AI');
  text(4, 'tutorial-chat', 40, 100, 'Chat (top right) opens a drawer: ask for a diagram or a change, and the agent\ndraws it on this canvas while you watch. You can keep editing at the same time.', 20);
  text(4, 'tutorial-cli', 40, 220, 'Agents in a terminal use the same canvas through the command line:\n   daigram describe          what is on the canvas\n   daigram check             find layout problems\n   daigram screenshot        see its own work', 20, { fontFamily: 3 });
  text(4, 'tutorial-more', 40, 400, 'Everything is saved as an ordinary .excalidraw file (File → Save to file),\nand File → Export & share makes a picture of the canvas or a frame.', 20);
  next(4, 3, '← Components');
  next(4, 0, 'Back to the start');

  const comment: CanvasComment = {
    id: 'tutorial-comment',
    number: 1,
    x: at(2).x + 800,
    y: at(2).y + 240,
    anchorElementId: 'tutorial-commented',
    dx: 300,
    dy: 0,
    status: 'open',
    messages: [{ from: 'agent', text: 'Click a pin to see its thread. Reply, resolve or reopen it here.', at: now }],
    createdAt: now,
    updatedAt: now
  };
  return { elements, comments: [comment] };
}
