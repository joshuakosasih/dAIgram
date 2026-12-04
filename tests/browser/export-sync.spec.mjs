import { test, expect } from '@playwright/test';

const syncButton = page => page.getByRole('button', { name: 'Sync to Backend', exact: true });
const serverRectangles = async request =>
  (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted && e.type === 'rectangle');

async function startDrawing(page, request) {
  const frames = [];
  page.on('websocket', socket => socket.on('framereceived', frame => frames.push(String(frame.payload))));
  expect((await request.post('/api/elements/sync', { data: { elements: [] } })).ok()).toBeTruthy();
  await page.goto('/');
  await expect(syncButton(page)).toBeEnabled();
  const { width, height } = page.viewportSize();
  await page.mouse.click(width - 100, height - 40);
  await page.keyboard.press('r');
  await page.mouse.move(300, 300);
  await page.mouse.down();
  await page.mouse.move(420, 380, { steps: 6 });
  return frames;
}

// The tab posts its rendering once it has handled the export request, which the server sends after re-sending its scene.
const startExport = async (page, request) => {
  const rendered = page.waitForRequest(r => r.url().endsWith('/api/export/image/result'));
  const response = request.post('/api/export/image', { data: { format: 'png', renderer: 'browser' } });
  await rendered;
  return response;
};

test('a browser export does not discard a shape being drawn', async ({ page, request }) => {
  await startDrawing(page, request);
  const exported = await startExport(page, request);
  await page.mouse.move(520, 440, { steps: 6 });
  await page.mouse.up();
  expect(exported.ok()).toBeTruthy();
  await expect.poll(async () => (await serverRectangles(request)).length).toBe(1);
});

test('a browser export during a drag keeps an agent update that is still held back', async ({ page, request }) => {
  const frames = await startDrawing(page, request);
  const agent = { type: 'rectangle', x: 900, y: 300, width: 100, height: 60, backgroundColor: '#ffc9c9', fillStyle: 'solid' };
  expect((await request.post('/api/elements', { data: agent })).ok()).toBeTruthy();
  const exported = request.post('/api/export/image', { data: { format: 'png', renderer: 'browser' } });
  // The export request itself is held behind the agent update until the drag ends.
  await expect.poll(() => frames.some(f => f.includes('"forExport":true'))).toBe(true);
  await page.mouse.move(520, 440, { steps: 6 });
  await page.mouse.up();
  expect((await exported).ok()).toBeTruthy();
  await expect.poll(async () => (await serverRectangles(request)).length).toBe(2);
});

test('a browser export does not discard a shape drawn just before it', async ({ page, request }) => {
  await startDrawing(page, request);
  await page.mouse.move(520, 440, { steps: 6 });
  await page.mouse.up();
  const exported = await request.post('/api/export/image', { data: { format: 'png', renderer: 'browser' } });
  expect(exported.ok()).toBeTruthy();
  await expect.poll(async () => (await serverRectangles(request)).length).toBe(1);
});
