import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';
import { paintedBox } from './canvas-pixels.mjs';

const RED = [255, 201, 201]; // #ffc9c9, the colour of the elements the "AI" adds
const BLUE = [165, 216, 255]; // #a5d8ff

const rect = (id, x, y, backgroundColor, index) => ({
  ...base, id, type: 'rectangle', x, y, width: 160, height: 100, backgroundColor, index,
});
const aiElement = { type: 'rectangle', x: 900, y: 300, width: 100, height: 60, backgroundColor: '#ffc9c9', fillStyle: 'solid' };

async function openCanvas(page, request, elements = []) {
  expect((await request.post('/api/elements/sync', { data: { elements } })).ok()).toBeTruthy();
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  if (elements.length) await expect.poll(() => paintedBox(page, BLUE)).not.toBeNull();
  const { width, height } = page.viewportSize();
  await page.mouse.click(width - 100, height - 40);
}

// Two animation frames: whatever the app was going to paint for the last event has been painted.
const afterRender = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));

async function syncAndRead(page, request) {
  await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/elements/sync') && r.ok()),
    page.getByRole('button', { name: 'Sync to Backend', exact: true }).click(),
  ]);
  return (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted);
}

test('an update from the AI waits for a drag in progress, and the drawn shape keeps its full size', async ({ page, request }) => {
  await openCanvas(page, request);
  await page.keyboard.press('r');
  await page.mouse.move(300, 300);
  await page.mouse.down();
  await page.mouse.move(420, 380, { steps: 6 });

  expect((await request.post('/api/elements', { data: aiElement })).ok()).toBeTruthy();
  await afterRender(page);
  await page.waitForTimeout(300); // time for the message to arrive: it must still be held back
  expect(await paintedBox(page, RED)).toBeNull();

  await page.mouse.move(520, 440, { steps: 6 });
  await afterRender(page); // Excalidraw handles pointer moves on animation frames; release only after the last one
  await page.mouse.up();
  await expect.poll(() => paintedBox(page, RED)).not.toBeNull();

  const elements = await syncAndRead(page, request);
  const drawn = elements.filter(e => e.type === 'rectangle' && e.backgroundColor !== '#ffc9c9');
  expect(drawn).toHaveLength(1);
  expect([drawn[0].width, drawn[0].height]).toEqual([220, 140]);
  expect(elements.filter(e => e.backgroundColor === '#ffc9c9')).toHaveLength(1);
});

test('a viewport request waits behind the updates it depends on', async ({ page, request }) => {
  await openCanvas(page, request);
  await page.keyboard.press('r');
  await page.mouse.move(300, 300);
  await page.mouse.down();
  await page.mouse.move(420, 380, { steps: 6 });

  const created = await request.post('/api/elements', { data: { ...aiElement, x: 4000, y: 3000 } });
  const { element } = await created.json();
  const viewport = request.post('/api/viewport', { data: { scrollToElementIds: [element.id] } });
  await afterRender(page);
  await page.waitForTimeout(300); // time for both messages to arrive: neither may run yet
  expect(await paintedBox(page, RED)).toBeNull();

  await page.mouse.up();
  const response = await viewport;
  expect(response.ok(), await response.text()).toBeTruthy();
  await expect.poll(() => paintedBox(page, RED)).not.toBeNull();
});

test('an update held back during a drag does not stop the drawn shape from syncing', async ({ page, request }) => {
  await openCanvas(page, request);
  await page.keyboard.press('r');
  await page.mouse.move(300, 300);
  await page.mouse.down();
  await page.mouse.move(420, 380, { steps: 6 });
  expect((await request.post('/api/elements', { data: aiElement })).ok()).toBeTruthy();
  await afterRender(page);
  await page.waitForTimeout(300); // time for the update to arrive: it must still be held back
  await page.mouse.move(520, 440, { steps: 6 });
  await afterRender(page);
  await page.mouse.up();

  await expect.poll(async () =>
    (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted).map(e => [e.width, e.height]).sort()
  ).toEqual([[100, 60], [220, 140]]);
});

test('auto-sync waits until the gesture is over, then sends the finished scene once', async ({ page, request }) => {
  await openCanvas(page, request);
  const syncs = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/api/elements/sync')) syncs.push(r.postDataJSON());
  });
  await page.keyboard.press('r');
  await page.mouse.move(300, 300);
  await page.mouse.down();
  await page.mouse.move(420, 380, { steps: 6 });
  await page.waitForTimeout(1800); // longer than the auto-sync debounce (1.2 s)
  await page.mouse.move(430, 390, { steps: 3 });
  expect(syncs).toHaveLength(0);

  await page.mouse.up();
  await expect.poll(() => syncs.length, { timeout: 8000 }).toBe(1);
  expect(syncs[0].elements.filter(e => e.type === 'rectangle' && !e.isDeleted)).toHaveLength(1);
});

test('text being edited is not replaced by an incoming update', async ({ page, request }) => {
  await openCanvas(page, request);
  await page.keyboard.press('t');
  await page.mouse.click(600, 600);
  const editor = page.locator('textarea.excalidraw-wysiwyg');
  await expect(editor).toBeVisible();
  await page.keyboard.type('hello');

  expect((await request.post('/api/elements', { data: aiElement })).ok()).toBeTruthy();
  await page.waitForTimeout(300); // time for the message to arrive: it must still be held back
  expect(await paintedBox(page, RED)).toBeNull();
  await expect(editor).toHaveValue('hello');

  await page.keyboard.press('Escape');
  await expect.poll(() => paintedBox(page, RED)).not.toBeNull();
  const elements = await syncAndRead(page, request);
  expect(elements.find(e => e.type === 'text')?.text).toBe('hello');
});

test('AI updates leave the zoom and scroll position alone', async ({ page, request }) => {
  await openCanvas(page, request, [rect('A', 100, 100, '#a5d8ff', 'a0')]);
  await page.mouse.move(640, 450);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -500);
  await page.keyboard.up('Control');
  await page.mouse.wheel(250, 150);
  await afterRender(page);
  await page.waitForTimeout(300);
  const before = await paintedBox(page, BLUE);

  await request.post('/api/elements', { data: { ...aiElement, x: 40, y: 40 } });
  await request.post('/api/elements/batch', { data: { elements: [{ ...aiElement, x: 500, y: 500 }, { ...aiElement, type: 'ellipse', x: 600, y: 500 }] } });
  await expect.poll(() => paintedBox(page, RED)).not.toBeNull();
  await page.waitForTimeout(300);

  expect(await paintedBox(page, BLUE)).toEqual(before);
});
