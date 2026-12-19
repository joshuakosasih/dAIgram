import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';
import { paintedBox } from './canvas-pixels.mjs';

// The frames are listed in the side panel.
test.beforeEach(({ page }) => page.addInitScript(() => localStorage.setItem('daigram-canvas-panel', 'open')));

const BLUE = [165, 216, 255]; // #a5d8ff
const RED = [255, 201, 201]; // #ffc9c9

const frame = (id, name, x, index) => ({ ...base, id, type: 'frame', name, x, y: 0, width: 800, height: 500, index });
const child = (id, frameId, x, color, index) => ({
  ...base, id, type: 'rectangle', x, y: 150, width: 300, height: 200, backgroundColor: color, frameId, index,
});
const twoFrames = () => [
  frame('fa', 'Alpha', 0, 'a0'), child('ca', 'fa', 200, '#a5d8ff', 'a1'),
  frame('fb', 'Beta', 1200, 'a2'), child('cb', 'fb', 1400, '#ffc9c9', 'a3'),
];

async function openCanvas(page, request, elements = []) {
  expect((await request.post('/api/elements/sync', { data: { elements } })).ok()).toBeTruthy();
  for (const c of (await (await request.get('/api/comments')).json()).comments) await request.delete(`/api/comments/${c.id}`);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
}

const row = (page, name) => page.getByRole('treeitem', { name: new RegExp(`^${name}`) });
const serverFrames = async request => (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted && e.type === 'frame');
const serverElements = async request => (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted);

test('the list shows the frames, and a click scrolls its frame into view', async ({ page, request }) => {
  await openCanvas(page, request, twoFrames());
  await expect(page.getByRole('treeitem')).toHaveText(['Alpha', 'Beta']);

  await row(page, 'Beta').click();
  await expect.poll(() => paintedBox(page, RED)).not.toBeNull();
  await expect.poll(() => paintedBox(page, BLUE)).toBeNull();
  await row(page, 'Alpha').click();
  await expect.poll(() => paintedBox(page, BLUE)).not.toBeNull();
  await expect.poll(() => paintedBox(page, RED)).toBeNull();
});

test('moving a frame moves no row, and a row still finds its frame', async ({ page, request }) => {
  await openCanvas(page, request, twoFrames());
  await request.put('/api/elements/fa', { data: { x: 3000 } });
  await request.put('/api/elements/ca', { data: { x: 3200 } });
  await expect.poll(() => paintedBox(page, BLUE)).toBeNull(); // the move has reached the page
  await expect(page.getByRole('treeitem')).toHaveText(['Alpha', 'Beta']);
  await row(page, 'Alpha').click();
  await expect.poll(() => paintedBox(page, BLUE)).not.toBeNull();
  await expect.poll(() => paintedBox(page, RED)).toBeNull();
});

test('dragging a frame in the list reorders it and moves no frame', async ({ page, request }) => {
  await openCanvas(page, request, twoFrames());
  await row(page, 'Beta').dragTo(row(page, 'Alpha'));
  await expect(page.getByRole('treeitem')).toHaveText(['Beta', 'Alpha']);
  await expect.poll(async () => (await serverFrames(request)).map(f => [f.id, f.customData?.frameOrder]).sort()).toEqual([['fa', 1], ['fb', 0]]);
  expect((await serverFrames(request)).map(f => [f.id, f.x]).sort()).toEqual([['fa', 0], ['fb', 1200]]);
  await page.reload();
  await expect(page.getByRole('treeitem')).toHaveText(['Beta', 'Alpha']);
});

test('a frame order changed from outside, as by frame reorder, reaches the list', async ({ page, request }) => {
  await openCanvas(page, request, twoFrames());
  await expect(page.getByRole('treeitem')).toHaveText(['Alpha', 'Beta']);
  for (const [id, order] of [['fb', 0], ['fa', 1]]) {
    expect((await request.put(`/api/elements/${id}`, { data: { customData: { frameOrder: order } } })).ok()).toBeTruthy();
  }
  await expect(page.getByRole('treeitem')).toHaveText(['Beta', 'Alpha']);
});

test('the active row follows the view as the canvas is panned', async ({ page, request }) => {
  await openCanvas(page, request, twoFrames());
  await row(page, 'Alpha').click();
  await expect(row(page, 'Alpha')).toHaveAttribute('aria-selected', 'true');
  await page.mouse.move(640, 450);
  await page.keyboard.down('Shift');
  await page.mouse.wheel(0, 1600);
  await page.keyboard.up('Shift');
  await expect(row(page, 'Beta')).toHaveAttribute('aria-selected', 'true');
  await expect(row(page, 'Alpha')).toHaveAttribute('aria-selected', 'false');
});

test('+ Frame adds a frame after the last frame, named and ready to rename', async ({ page, request }) => {
  await openCanvas(page, request);
  await page.getByRole('button', { name: 'Add frame' }).click();
  const name = page.getByRole('textbox', { name: 'Frame name' });
  await expect(name).toHaveValue('Frame 1');
  await name.fill('Intro');
  await page.keyboard.press('Enter');
  await expect(row(page, 'Intro')).toBeVisible();

  await page.getByRole('button', { name: 'Add frame' }).click();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await serverFrames(request)).length).toBe(2);
  const [first, second] = (await serverFrames(request)).sort((a, b) => a.x - b.x);
  expect(first.name).toBe('Intro');
  expect(second.name).toBe('Frame 1');
  expect(second.x).toBeGreaterThanOrEqual(first.x + first.width);
});

test('frame names stay unique: a new frame skips a taken name, and a duplicate rename is suffixed', async ({ page, request }) => {
  await openCanvas(page, request, [frame('fa', 'Frame 2', 0, 'a0'), frame('fb', 'Beta', 1200, 'a1')]);
  await page.getByRole('button', { name: 'Add frame' }).click();
  await expect(page.getByRole('textbox', { name: 'Frame name' })).toHaveValue('Frame 1');
  await page.keyboard.press('Enter');
  await row(page, 'Beta').dblclick();
  await page.getByRole('textbox', { name: 'Frame name' }).fill('frame 2');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('treeitem')).toHaveText(['Frame 2', 'frame 2 2', 'Frame 1']);
});

test('double-click renames a frame', async ({ page, request }) => {
  await openCanvas(page, request, twoFrames());
  await row(page, 'Beta').dblclick();
  await page.getByRole('textbox', { name: 'Frame name' }).fill('Billing');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('treeitem')).toHaveText(['Alpha', 'Billing']);
  await expect.poll(async () => (await serverFrames(request)).map(f => f.name).sort()).toEqual(['Alpha', 'Billing']);
});

test('Delete frame removes the frame and its shapes, only after confirmation', async ({ page, request }) => {
  await openCanvas(page, request, twoFrames());
  const messages = [];
  page.once('dialog', d => { messages.push(d.message()); d.dismiss(); });
  await row(page, 'Beta').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete frame' }).click();
  await expect.poll(() => messages.length).toBe(1);
  expect(messages[0]).toBe('Delete "Beta" and its 1 shape?');
  expect((await serverFrames(request)).length).toBe(2);

  page.once('dialog', d => d.accept());
  await row(page, 'Beta').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete frame' }).click();
  await expect(page.getByRole('treeitem')).toHaveText(['Alpha']);
  await expect.poll(async () => (await serverElements(request)).map(e => e.id).sort()).toEqual(['ca', 'fa']);
});

// The frame's border is its handle: a click on it selects the frame, not the shapes inside.
const selectFrame = async page => { await page.mouse.click((await page.locator('.excalidraw').boundingBox()).x + 2, 300); await expect(trash(page)).toBeVisible(); };
const trash = page => page.locator('.selected-shape-actions').getByRole('button', { name: 'Delete', exact: true });

test('the Delete key and the panel trash button delete a selected frame with its shapes, in one undo step', async ({ page, request }) => {
  await openCanvas(page, request, twoFrames());
  await expect.poll(() => paintedBox(page, BLUE)).not.toBeNull();
  const messages = [];
  page.on('dialog', d => { messages.push(d.message()); d.accept(); });

  await selectFrame(page);
  await page.keyboard.press('Delete');
  await expect(page.getByRole('treeitem')).toHaveText(['Beta']);
  await expect.poll(async () => (await serverElements(request)).map(e => e.id).sort()).toEqual(['cb', 'fb']);
  expect(messages).toEqual(['Delete "Alpha" and its 1 shape?']);

  await page.keyboard.press('Control+z');
  await expect(page.getByRole('treeitem')).toHaveText(['Alpha', 'Beta']);
  await expect.poll(async () => (await serverElements(request)).map(e => e.id).sort()).toEqual(['ca', 'cb', 'fa', 'fb']);

  await selectFrame(page);
  await trash(page).click();
  await expect.poll(async () => (await serverElements(request)).map(e => e.id).sort()).toEqual(['cb', 'fb']);
  expect(messages.length).toBe(2);
});

test('Select all and Delete removes a frame, its shapes and the labels of the shapes outside it', async ({ page, request }) => {
  const free = { ...child('free', null, 900, '#ffc9c9', 'a2'), frameId: null, label: { text: 'Hi' } };
  await openCanvas(page, request, [frame('fa', 'Alpha', 0, 'a0'), child('ca', 'fa', 200, '#a5d8ff', 'a1'), free]);
  page.once('dialog', d => d.accept());
  await page.mouse.click(1000, 800);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await serverElements(request)).map(e => e.id)).toEqual([]);
});

test('an empty frame is deleted without asking', async ({ page, request }) => {
  await openCanvas(page, request, [frame('fa', 'Alpha', 0, 'a0')]);
  page.on('dialog', d => { throw new Error(`unexpected dialog: ${d.message()}`); });
  await selectFrame(page);
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await serverElements(request)).length).toBe(0);
});

test('a long frame name is cut short in its row, with the whole name on hover', async ({ page, request }) => {
  const long = 'A frame with a far too long name for a row';
  await openCanvas(page, request, [frame('fa', long, 0, 'a0'), frame('fb', 'Beta', 1200, 'a1')]);
  const first = page.getByRole('treeitem').first();
  await expect(first).toHaveAttribute('title', long);
  expect((await first.boundingBox()).width).toBeLessThan(200);
});

test('Delete frame removes the text labels of its shapes too', async ({ page, request }) => {
  const labelled = { ...child('ca', 'fa', 200, '#a5d8ff', 'a1'), label: { text: 'Hello' } };
  await openCanvas(page, request, [frame('fa', 'Alpha', 0, 'a0'), labelled, frame('fb', 'Beta', 1200, 'a2'), child('cb', 'fb', 1400, '#ffc9c9', 'a3')]);
  await row(page, 'Alpha').click({ button: 'right' });
  page.once('dialog', d => d.accept());
  await page.getByRole('menuitem', { name: 'Delete frame' }).click();
  await expect.poll(async () => (await serverElements(request)).map(e => e.id).sort()).toEqual(['cb', 'fb']);
});

test('a label left in another frame than its shape does not stop the scene loading', async ({ page, request }) => {
  const shape = { ...child('ca', 'fa', 200, '#a5d8ff', 'a1'), boundElements: [{ id: 'ca-label', type: 'text' }] };
  const label = {
    ...base, id: 'ca-label', type: 'text', text: 'Hello', originalText: 'Hello', containerId: 'ca', frameId: 'fb',
    x: 250, y: 220, width: 60, height: 25, index: 'a2V', fontSize: 20, fontFamily: 5, textAlign: 'center', verticalAlign: 'middle', lineHeight: 1.25,
  };
  await openCanvas(page, request, [frame('fa', 'Alpha', 0, 'a0'), shape, label, frame('fb', 'Beta', 1200, 'a3')]);
  await expect(page.locator('.scene-load-status')).toHaveCount(0);
  await expect(page.getByRole('treeitem')).toHaveText(['Alpha', 'Beta']);
});

test('everything outside the current frame is dimmed, and Focus turns it off and stays off', async ({ page, request }) => {
  await openCanvas(page, request, twoFrames());
  await row(page, 'Alpha').click();
  const veil = page.locator('.frame-dim');
  await expect(veil).toBeVisible();
  const shown = await veil.boundingBox();
  expect(shown.width).toBeGreaterThan(300);
  expect(shown.x).toBeGreaterThanOrEqual(0);

  await page.getByRole('button', { name: 'Focus' }).click();
  await expect(veil).toBeHidden();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await row(page, 'Alpha').click();
  await expect(page.getByRole('button', { name: 'Focus' })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.frame-dim')).toBeHidden();
});

test('Make frame from selection wraps the selected shapes in a new frame', async ({ page, request }) => {
  await openCanvas(page, request, [{ ...base, id: 'loose', type: 'rectangle', x: 400, y: 300, width: 200, height: 120, backgroundColor: '#a5d8ff', index: 'a0' }]);
  await expect.poll(() => paintedBox(page, BLUE)).not.toBeNull();
  const box = await paintedBox(page, BLUE);
  await page.mouse.click(box.left + 20, box.top + 20);
  await page.getByRole('button', { name: 'Make frame from selection' }).click();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await serverFrames(request)).length).toBe(1);
  const [made] = await serverFrames(request);
  const loose = (await serverElements(request)).find(e => e.id === 'loose');
  expect(loose.frameId).toBe(made.id);
  expect(made.x).toBeLessThan(400);
  expect(made.x + made.width).toBeGreaterThan(600);
});

test('Fit frame to content shrinks a frame to its shapes', async ({ page, request }) => {
  await openCanvas(page, request, twoFrames());
  await row(page, 'Alpha').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Fit frame to content' }).click();
  await expect.poll(async () => (await serverFrames(request)).find(f => f.id === 'fa').width).toBe(396);
});

test('a row shows how many open comments sit inside its frame', async ({ page, request }) => {
  await openCanvas(page, request, twoFrames());
  await request.post('/api/comments', { data: { text: 'in beta', x: 1500, y: 100, from: 'agent' } });
  await request.post('/api/comments', { data: { text: 'also beta', x: 1600, y: 200, from: 'agent' } });
  await request.post('/api/comments', { data: { text: 'in alpha', x: 100, y: 100, from: 'agent' } });
  await expect(row(page, 'Beta').getByLabel('2 open comments')).toBeVisible();
  await expect(row(page, 'Alpha').getByLabel('1 open comments')).toBeVisible();
});

test('Escape cancels a rename instead of committing it on blur', async ({ page, request }) => {
  await openCanvas(page, request, twoFrames());
  await row(page, 'Beta').dblclick();
  await page.getByRole('textbox', { name: 'Frame name' }).fill('Oops');
  await page.keyboard.press('Escape');
  await expect(row(page, 'Beta')).toBeVisible();
  await expect(page.getByRole('treeitem')).toHaveText(['Alpha', 'Beta']);
});

test('the scroll-back button is not covered by the frame bar', async ({ page, request }) => {
  await openCanvas(page, request, twoFrames());
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, 6000);
  const button = page.getByRole('button', { name: 'Scroll back to content' });
  await expect(button).toBeVisible();
  const [b, bar] = [await button.boundingBox(), await page.getByRole('toolbar', { name: 'Frames' }).boundingBox()];
  expect(b.y + b.height).toBeLessThanOrEqual(bar.y);
  const middle = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.scroll-back-to-content') !== null, middle)).toBe(true);
});

test('a #frame= link opens that frame, by name or by id, and clicking a frame updates the link', async ({ page, request }) => {
  expect((await request.post('/api/elements/sync', { data: { elements: twoFrames() } })).ok()).toBeTruthy();
  await page.goto('/#frame=beta');
  await expect(row(page, 'Beta')).toHaveAttribute('aria-selected', 'true');
  await row(page, 'Alpha').click();
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#frame=Alpha');

  await page.evaluate(() => { location.hash = '#frame=fb'; });
  await expect(row(page, 'Beta')).toHaveAttribute('aria-selected', 'true');
});

test('a frame added with + Frame becomes the link', async ({ page, request }) => {
  expect((await request.post('/api/elements/sync', { data: { elements: twoFrames() } })).ok()).toBeTruthy();
  await page.goto('/#frame=alpha');
  await page.getByRole('button', { name: 'Add frame' }).click();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#frame=Frame%201');
});

test('a #frame= link to a missing frame is ignored, and other hashes are left alone', async ({ page, request }) => {
  expect((await request.post('/api/elements/sync', { data: { elements: twoFrames() } })).ok()).toBeTruthy();
  await page.goto('/#frame=nope');
  await expect(page.getByRole('treeitem')).toHaveCount(2);
  await page.goto('about:blank');
  await page.goto('/#something-else');
  await expect(page.getByRole('treeitem')).toHaveCount(2);
  await row(page, 'Beta').click();
  expect(await page.evaluate(() => location.hash)).toBe('#something-else');
});
