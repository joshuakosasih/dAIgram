import { test, expect } from '@playwright/test';
import { base, pixelFile } from './fixtures.mjs';
import { paintedBox, settled } from './canvas-pixels.mjs';

const BLUE = [165, 216, 255];
const RED = [255, 201, 201];
const box = (id, x, y, backgroundColor = '#e9ecef', index = 'a0') => ({ ...base, id, type: 'rectangle', x, y, width: 140, height: 90, backgroundColor, index });
const start = () => [box('keep', 200, 200, '#a5d8ff', 'a0'), box('other', 500, 200, '#ffc9c9', 'a1')];

const stored = async request => (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted);
const ids = async request => (await stored(request)).map(e => e.id).sort();
const syncButton = page => page.getByRole('button', { name: 'Sync to Backend', exact: true });

async function seed(request, elements) {
  expect((await request.post('/api/elements/sync', { data: { elements } })).ok()).toBeTruthy();
}

// What a page shows, read back through its own "Save to file".
async function shown(page) {
  await page.getByRole('button', { name: 'File', exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Save to file' }).click()]);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString()).elements;
}
const shownIds = async page => (await shown(page)).map(e => e.id).sort();

// A tab whose saves wait until released, so two tabs can both hold unsaved edits.
async function openTab(browser, contextOptions) {
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  const held = [];
  let holding = false;
  let socket;
  let refused = false;
  await page.route('**/api/elements/sync', async route => {
    if (holding) await new Promise(release => held.push(release));
    await (refused ? route.abort() : route.continue());
  });
  await page.routeWebSocket('**', client => {
    if (refused) return client.close({ code: 1012 });
    const server = client.connectToServer();
    socket = client;
    server.onMessage(message => client.send(message));
  });
  await page.goto('/');
  await expect(syncButton(page)).toBeEnabled();
  await settled(page, BLUE);
  await page.mouse.click(1100, 800);
  return {
    page,
    context,
    hold() { holding = true; },
    // The edit is made and its save is on the way, built from what the tab knew then.
    saving: () => expect.poll(() => held.length).toBe(1),
    release() { holding = false; held.splice(0).forEach(release => release()); },
    offline() { refused = true; socket.close({ code: 1012 }); },
    online() { refused = false; },
  };
}

async function draw(page, x, y) {
  await page.keyboard.press('r');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 100, y + 70, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.press('Escape');
}

async function centreOf(page, colour) {
  const at = await settled(page, colour);
  return [(at.left + at.right) / 2, (at.top + at.bottom) / 2];
}

async function remove(page, colour) {
  await page.mouse.click(...await centreOf(page, colour));
  await page.keyboard.press('Delete');
  await expect.poll(() => paintedBox(page, colour)).toBeNull();
}

async function drag(page, colour, dy) {
  const [x, y] = await centreOf(page, colour);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + dy, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.press('Escape');
}

let tabs = [];
const open = async (browser, contextOptions) => {
  const tab = await openTab(browser, contextOptions);
  tabs.push(tab);
  return tab;
};
test.afterEach(async () => {
  for (const tab of tabs.splice(0)) await tab.context.close();
});

test.beforeEach(async ({ request }) => { await seed(request, start()); });

for (const first of [0, 1]) {
  test(`what two tabs add is all kept and reaches both, tab ${first + 1} saving first`, async ({ browser, request, contextOptions }) => {
    const pair = [await open(browser, contextOptions), await open(browser, contextOptions)];
    pair.forEach(tab => tab.hold());
    await draw(pair[0].page, 300, 500);
    await draw(pair[1].page, 700, 500);
    for (const tab of pair) await tab.saving();
    pair[first].release();
    await expect.poll(async () => (await stored(request)).length).toBe(3);
    pair[1 - first].release();
    await expect.poll(async () => (await stored(request)).length).toBe(4);
    const all = await ids(request);
    for (const tab of pair) await expect.poll(() => shownIds(tab.page)).toEqual(all);
  });

  test(`an edit beats a deletion of the same element, the ${first ? 'edit' : 'deletion'} saved first`, async ({ browser, request, contextOptions }) => {
    const [deleter, editor] = [await open(browser, contextOptions), await open(browser, contextOptions)];
    const pair = [deleter, editor];
    pair.forEach(tab => tab.hold());
    await remove(deleter.page, BLUE);
    await remove(deleter.page, RED);
    await drag(editor.page, BLUE, 150);
    for (const tab of pair) await tab.saving();
    pair[first].release();
    // One read for both conditions: a save can land between two.
    await expect.poll(async () => { const now = await stored(request); return now.length === 2 && now[0].y === 200; }).toBe(false);
    pair[1 - first].release();
    // "other" was only deleted; "keep" was also moved.
    await expect.poll(async () => (await stored(request)).map(e => [e.id, e.y])).toEqual([['keep', 350]]);
    for (const tab of pair) await expect.poll(async () => (await shown(tab.page)).map(e => [e.id, e.y])).toEqual([['keep', 350]]);
  });
}

test('changes made through the API survive a tab that has unsaved edits', async ({ browser, request, contextOptions }) => {
  const tab = await open(browser, contextOptions);
  tab.hold();
  await draw(tab.page, 300, 500);
  await tab.saving();
  expect((await request.post('/api/elements', { data: { id: 'agent', type: 'ellipse', x: 800, y: 500, width: 100, height: 60 } })).ok()).toBeTruthy();
  expect((await request.put('/api/elements/other', { data: { x: 600 } })).ok()).toBeTruthy();
  expect((await request.delete('/api/elements/keep')).ok()).toBeTruthy();
  await expect.poll(() => paintedBox(tab.page, BLUE)).toBeNull();
  tab.release();
  await expect.poll(async () => (await stored(request)).length).toBe(3);
  const after = await stored(request);
  expect(after.find(e => e.id === 'agent')).toBeTruthy();
  expect(after.find(e => e.id === 'other').x).toBe(600);
  expect(after.find(e => e.id === 'keep')).toBeUndefined();
  await expect.poll(() => shownIds(tab.page)).toEqual(await ids(request));
});

test('a tab that was offline keeps its unsaved edits and takes what happened meanwhile', async ({ browser, request, contextOptions }) => {
  const [away, here] = [await open(browser, contextOptions), await open(browser, contextOptions)];
  away.hold();
  await draw(away.page, 300, 500);
  await away.saving();
  away.offline();
  await expect(away.page.getByText('Disconnected')).toBeVisible();
  away.release();
  await draw(here.page, 700, 500);
  await remove(here.page, RED);
  await expect.poll(async () => (await stored(request)).map(e => e.id).includes('other')).toBe(false);
  away.online();
  await expect(syncButton(away.page)).toBeEnabled({ timeout: 15000 });
  await expect.poll(async () => (await stored(request)).length).toBe(3);
  const all = await ids(request);
  expect(all).not.toContain('other');
  for (const tab of [away, here]) await expect.poll(() => shownIds(tab.page)).toEqual(all);
});

test('undo takes back only what this tab did', async ({ browser, request, contextOptions }) => {
  const [a, b] = [await open(browser, contextOptions), await open(browser, contextOptions)];
  await draw(a.page, 300, 500);
  await expect.poll(async () => (await stored(request)).length).toBe(3);
  const [mine] = (await ids(request)).filter(id => !['keep', 'other'].includes(id));
  await draw(b.page, 700, 500);
  await expect.poll(async () => (await stored(request)).length).toBe(4);
  await expect.poll(() => shownIds(a.page)).toEqual(await ids(request));
  // "Save to file" took the focus, and Excalidraw reads keys only inside its container.
  await a.page.locator('.excalidraw').focus();
  await a.page.keyboard.press('Control+z');
  await expect.poll(async () => (await stored(request)).length).toBe(3);
  expect(await ids(request)).not.toContain(mine);
  await expect.poll(() => shownIds(b.page)).toEqual(await ids(request));
});

test('a picture added in one tab arrives in the other with its file', async ({ browser, request, contextOptions }) => {
  const [a, b] = [await open(browser, contextOptions), await open(browser, contextOptions)];
  await a.page.evaluate(async dataURL => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([await (await fetch(dataURL)).blob()], 'dot.png', { type: 'image/png' }));
    const target = document.querySelector('canvas.interactive');
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: 800, clientY: 600, dataTransfer: transfer }));
    }
  }, pixelFile.dataURL);
  await expect.poll(async () => (await stored(request)).some(e => e.type === 'image' && e.fileId)).toBe(true);
  const { fileId } = (await stored(request)).find(e => e.type === 'image');
  await expect.poll(async () => (await shown(b.page)).some(e => e.fileId === fileId)).toBe(true);
  await expect.poll(async () => (await request.get('/api/files')).json().then(r => !!r.files[fileId])).toBe(true);
});

test('two idle tabs stop saving: news from the server is not sent back', async ({ browser, request, contextOptions }) => {
  const pair = [await open(browser, contextOptions), await open(browser, contextOptions)];
  let saves = 0;
  pair.forEach(tab => tab.page.on('request', r => { if (r.url().endsWith('/api/elements/sync')) saves += 1; }));
  expect((await request.post('/api/elements/batch', { data: { elements: [
    { id: 'a', type: 'rectangle', x: 200, y: 450, width: 120, height: 70, label: { text: 'A' } },
    { id: 'b', type: 'rectangle', x: 600, y: 450, width: 120, height: 70 },
    { id: 'ab', type: 'arrow', x: 0, y: 0, start: { id: 'a' }, end: { id: 'b' } },
  ] } })).ok()).toBeTruthy();
  await draw(pair[0].page, 900, 600);
  await expect.poll(async () => (await stored(request)).length).toBeGreaterThan(5);
  await pair[1].page.waitForTimeout(3000);
  const settledAt = saves;
  await pair[1].page.waitForTimeout(3000);
  expect(saves).toBe(settledAt);
  expect(saves).toBeLessThan(4);
  const after = await stored(request);
  expect(after.filter(e => e.type === 'text' && e.containerId === 'a')).toHaveLength(1);
});

test('a browser export does not cut off the shape being drawn', async ({ browser, request, contextOptions }) => {
  const { page } = await open(browser, contextOptions);
  await page.keyboard.press('r');
  await page.mouse.move(300, 500);
  await page.mouse.down();
  await page.mouse.move(340, 540, { steps: 4 });
  expect((await request.post('/api/elements', { data: { id: 'agent', type: 'ellipse', x: 800, y: 500, width: 100, height: 60 } })).ok()).toBeTruthy();
  const exported = request.post('/api/export/image', { data: { format: 'png', renderer: 'browser' } });
  await page.waitForTimeout(1500); // the export re-sends the scene, then asks for the picture
  await page.mouse.move(500, 650, { steps: 8 });
  await page.mouse.up();
  expect((await exported).ok()).toBeTruthy();
  await expect.poll(async () => (await stored(request)).filter(e => e.type === 'rectangle' && e.width === 200 && e.height === 150).length).toBe(1);
});

test('undoing a deletion puts the shape back where it was in the stack, also after news', async ({ browser, request, contextOptions }) => {
  const { page } = await open(browser, contextOptions);
  await remove(page, BLUE);
  await expect.poll(() => ids(request)).toEqual(['other']);
  expect((await request.put('/api/elements/other', { data: { x: 520 } })).ok()).toBeTruthy();
  await expect.poll(async () => (await shown(page))[0].x).toBe(520);
  await page.locator('.excalidraw').focus();
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await stored(request)).map(e => e.id)).toEqual(['keep', 'other']);
  expect((await shown(page)).map(e => e.id)).toEqual(['keep', 'other']);
});

// As an agent leaves them: shorthand only a page turns into elements.
async function seedShorthand(request) {
  expect((await request.delete('/api/elements/clear')).ok()).toBeTruthy();
  expect((await request.post('/api/elements/batch', { data: { elements: [
    { id: 'a', type: 'rectangle', x: 200, y: 200, width: 140, height: 90, backgroundColor: '#a5d8ff', fillStyle: 'solid', label: { text: 'A' } },
    { id: 'b', type: 'rectangle', x: 200, y: 400, width: 240, height: 190, backgroundColor: '#ffc9c9', fillStyle: 'solid' },
  ] } })).ok()).toBeTruthy();
}

test('another tab rewriting an agent\'s shapes does not bring back a deleted one', async ({ browser, request, contextOptions }) => {
  await seedShorthand(request);
  const [mover, deleter] = [await open(browser, contextOptions), await open(browser, contextOptions)];
  [mover, deleter].forEach(tab => tab.hold());
  await remove(deleter.page, RED);
  await drag(mover.page, BLUE, -50);
  for (const tab of [mover, deleter]) await tab.saving();
  mover.release();
  await expect.poll(async () => (await stored(request)).find(e => e.id === 'a').y).toBe(150);
  deleter.release();
  await expect.poll(() => ids(request)).toEqual(['a', 'a-label']);
  for (const tab of [mover, deleter]) await expect.poll(() => shownIds(tab.page)).toEqual(['a', 'a-label']);
});

// The label comes back with its shape, whether it is in the same news or was in earlier news.
for (const [name, edit] of [
  // Recolouring leaves the label as it was, so it reaches the server as the page's own rewrite, beside the shape.
  ['another tab recolouring the shape', async mover => {
    await mover.page.mouse.click(...await centreOf(mover.page, BLUE));
    await mover.page.getByTestId('color-top-pick-#b2f2bb').click();
  }],
  ['an agent recolouring it after another tab wrote its label', async (mover, request) => {
    await drag(mover.page, RED, 50);
    await expect.poll(async () => (await stored(request)).map(e => e.id)).toContain('a-label');
    expect((await request.put('/api/elements/a', { data: { backgroundColor: '#b2f2bb' } })).ok()).toBeTruthy();
  }],
]) {
  test(`a deletion refused because of ${name} leaves the shape its label`, async ({ browser, request, contextOptions }) => {
    await seedShorthand(request);
    const [mover, deleter] = [await open(browser, contextOptions), await open(browser, contextOptions)];
    deleter.hold();
    await remove(deleter.page, BLUE);
    await deleter.saving();
    await edit(mover, request);
    await expect.poll(async () => (await shownIds(deleter.page)).includes('a-label')).toBe(true);
    deleter.release();
    await deleter.page.waitForTimeout(2500);
    for (const scene of [await stored(request), await shown(deleter.page), await shown(mover.page)]) {
      expect(scene.map(e => e.id).sort()).toEqual(['a', 'a-label', 'b']);
      expect(scene.find(e => e.id === 'a-label').containerId).toBe('a');
      expect(scene.find(e => e.id === 'a').boundElements.map(e => e.id)).toEqual(['a-label']);
    }
  });
}

test('the label a page makes for an agent\'s shape stays on the shape in the stack', async ({ browser, request, contextOptions }) => {
  await seedShorthand(request);
  const { page } = await open(browser, contextOptions);
  expect((await request.post('/api/elements/order', { data: { ids: ['b'], to: 'front' } })).ok()).toBeTruthy();
  await expect.poll(async () => (await shown(page)).map(e => e.id)).toEqual(['a', 'a-label', 'b']);
  await page.locator('.excalidraw').focus();
  await drag(page, BLUE, -50);
  await expect.poll(async () => (await stored(request)).map(e => e.id)).toEqual(['a', 'a-label', 'b']);
});

test('a change of stacking order does not let a later save slip past a clear', async ({ browser, request, contextOptions }) => {
  const tab = await open(browser, contextOptions);
  expect((await request.post('/api/elements/order', { data: { ids: ['keep'], to: 'front' } })).ok()).toBeTruthy();
  await expect.poll(async () => (await shown(tab.page)).map(e => e.id)).toEqual(['other', 'keep']);
  await tab.page.locator('.excalidraw').focus();
  tab.hold();
  await drag(tab.page, BLUE, 150);
  await tab.saving();
  expect((await request.delete('/api/elements/clear')).ok()).toBeTruthy();
  await expect.poll(() => shownIds(tab.page)).toEqual([]);
  tab.release();
  await tab.page.waitForTimeout(2500);
  expect(await ids(request)).toEqual([]);
});

// A font that arrives late makes the page lay its text out again, which must not use up what the ledger set aside.
test('laying the page out again keeps a label set aside for a deleted shape', async () => {
  const { SceneLedger } = await import('../../frontend/src/utils/sceneMerge.ts');
  const { revisionOf } = await import('../../dist/core/scene-merge.js');
  const ledger = new SceneLedger();
  const merge = (all, elements) => {
    const result = ledger.merge(all, { elements, deletedIds: [] }, { prepare: merged => merged });
    result.commit((result.scene ?? all).filter(e => !e.isDeleted));
    return result.scene;
  };
  const shape = { id: 'a', type: 'rectangle', seed: 1, version: 1 };
  const made = { id: 'a-label', type: 'text', containerId: 'a', seed: 2, version: 1 };
  merge([], [shape]);
  const deleted = [{ ...shape, version: 2, isDeleted: true }];
  merge(deleted, [{ ...made, normalized: { from: [], to: revisionOf(made) } }]);
  const restored = [{ ...shape, version: 3 }];
  ledger.relaying(restored)(restored);
  expect(merge(restored, []).map(e => e.id)).toEqual(['a', 'a-label']);
});

for (const [name, send] of [
  ['clear', request => request.delete('/api/elements/clear')],
  ['replacement', request => request.post('/api/elements/batch', { data: { replace: true, elements: [{ id: 'new', type: 'ellipse', x: 0, y: 0 }] } })],
]) {
  test(`a save on its way during a ${name} does not put elements back`, async ({ browser, request, contextOptions }) => {
    const tab = await open(browser, contextOptions);
    tab.hold();
    await drag(tab.page, BLUE, 150);
    await tab.saving();
    expect((await send(request)).ok()).toBeTruthy();
    const after = await ids(request);
    await expect.poll(() => shownIds(tab.page)).toEqual(after);
    tab.release();
    await tab.page.waitForTimeout(2500);
    expect(await ids(request)).toEqual(after);
  });
}
