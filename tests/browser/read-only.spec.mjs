import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';
import { paintedBox, settled } from './canvas-pixels.mjs';

const RO = { 'x-daigram-read-only': '1' };
const BLUE = [165, 216, 255]; // #a5d8ff
const RED = [255, 201, 201]; // #ffc9c9

const frame = (id, name, x, index) => ({ ...base, id, type: 'frame', name, x, y: 0, width: 800, height: 500, index });
const scene = () => [
  frame('fa', 'Alpha', 0, 'a0'),
  { ...base, id: 'go', type: 'rectangle', x: 200, y: 150, width: 300, height: 200, backgroundColor: '#a5d8ff', frameId: 'fa', index: 'a1', link: '?element=fb' },
  frame('fb', 'Beta', 1200, 'a2'),
];

test.afterEach(async ({ request }) => { await request.post('/api/elements/sync', { data: { elements: [] } }); });

// The header a proxy would add, on the page's requests and on its WebSocket.
async function viewer(browser, options = {}) {
  const context = await browser.newContext({ extraHTTPHeaders: RO, acceptDownloads: true, ...options });
  await context.addInitScript(() => localStorage.setItem('daigram-canvas-panel', 'open'));
  return context;
}

test('a read-only page views, follows links and live edits, and exports, with nothing to edit with', async ({ browser, page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: scene() } });
  await request.post('/api/comments', { data: { text: 'private note', x: 100, y: 100 } });
  const context = await viewer(browser);
  const view = await context.newPage();
  const refused = [];
  view.on('response', response => { if (response.status() === 403) refused.push(response.url()); });
  await view.goto('/');
  await expect(view.getByText('View only')).toBeVisible();
  await settled(view, BLUE);

  for (const name of ['Save now', 'Chat', /^Comments/, 'Edit', 'Feedback', 'Add frame', '+ New canvas', /^Actions for/]) await expect(view.getByRole('button', { name })).toHaveCount(0);
  await expect(view.locator('.comment-pin')).toHaveCount(0);
  await expect(view.getByTestId('toolbar-rectangle')).toHaveCount(0);
  await view.getByRole('button', { name: 'File', exact: true }).click();
  await expect(view.getByRole('menuitem')).toHaveText(['Save to file', 'Export & share…', 'Find on canvas', 'Help']);
  await view.keyboard.press('Escape');
  await expect(view.getByRole('treeitem')).toHaveText(['Alpha', 'Beta']);

  // Ctrl+right-click leaves no comment.
  const box = await paintedBox(view, BLUE);
  await view.keyboard.down('Control');
  await view.mouse.click(box.left + 20, box.top + 20, { button: 'right' });
  await view.keyboard.up('Control');
  await expect(view.getByRole('dialog', { name: 'New comment' })).toHaveCount(0);
  await view.keyboard.press('Escape');

  await view.keyboard.down('Control');
  await view.mouse.click((box.left + box.right) / 2, (box.top + box.bottom) / 2);
  await view.keyboard.up('Control');
  await expect(view.getByRole('treeitem', { name: 'Beta' })).toHaveAttribute('aria-selected', 'true');
  await view.getByRole('button', { name: '← Back' }).click();
  await expect(view.getByRole('treeitem', { name: 'Alpha' })).toHaveAttribute('aria-selected', 'true');

  await view.getByRole('button', { name: 'File', exact: true }).click();
  await view.getByRole('menuitem', { name: 'Export & share…' }).click();
  const download = view.waitForEvent('download');
  await view.getByRole('button', { name: 'Download' }).click();
  expect((await download).suggestedFilename()).toMatch(/\.png$/);
  await view.getByRole('button', { name: 'Close' }).click();

  // An edit made in an editing tab reaches the viewer.
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await settled(page, BLUE);
  const there = await paintedBox(page, BLUE);
  await page.mouse.click((there.left + there.right) / 2, (there.top + there.bottom) / 2);
  await page.keyboard.press('Control+d');
  await page.keyboard.press('Delete');
  await page.mouse.click((there.left + there.right) / 2, (there.top + there.bottom) / 2);
  await page.keyboard.press('Delete');
  await expect.poll(() => paintedBox(view, BLUE), { timeout: 10000 }).toBeNull();

  // And one made through the API.
  await request.post('/api/elements', { data: { id: 'new', type: 'rectangle', x: 200, y: 150, width: 100, height: 100, backgroundColor: '#ffc9c9' } });
  await settled(view, RED);
  expect(refused).toEqual([]);
  await view.screenshot({ path: test.info().outputPath('read-only.png') });
  await context.close();
});

test('the narrow layout of a read-only page has no editing controls either', async ({ browser, request }) => {
  await request.post('/api/elements/sync', { data: { elements: scene() } });
  const context = await viewer(browser, { viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true });
  const view = await context.newPage();
  await view.goto('/');
  await expect(view.getByText('View only')).toBeVisible();
  await settled(view, BLUE);
  for (const name of ['Chat', /^Comments/, 'Edit', 'Done']) await expect(view.getByRole('button', { name })).toHaveCount(0);
  await view.getByRole('button', { name: 'More' }).click();
  await expect(view.getByRole('menuitem', { name: 'Export & share…' })).toBeVisible();
  for (const name of ['Save now', 'Open file…', 'Clear canvas', 'Feedback…']) await expect(view.getByRole('menuitem', { name })).toHaveCount(0);
  await expect(view.getByRole('menuitemcheckbox', { name: 'Right-click to comment' })).toHaveCount(0);
  await view.screenshot({ path: test.info().outputPath('read-only-narrow.png') });
  await context.close();
});

test('an element that brings back a stored picture shows it on an open read-only page', async ({ browser, request }) => {
  const GREEN = [47, 158, 68];
  const dataURL = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#2f9e44"/></svg>').toString('base64')}`;
  const picture = { ...base, id: 'picture', type: 'image', x: 200, y: 150, width: 200, height: 200, fileId: 'kept-file', status: 'saved', scale: [1, 1] };
  await request.post('/api/files', { data: { files: [{ id: 'kept-file', mimeType: 'image/svg+xml', dataURL }] } });
  await request.post('/api/elements/sync', { data: { elements: [{ ...base, id: 'marker', type: 'rectangle', backgroundColor: '#a5d8ff', width: 100, height: 100 }] } });
  const context = await viewer(browser);
  const view = await context.newPage();
  await view.goto('/');
  await expect(view.locator('canvas.static')).toBeVisible();
  await settled(view, BLUE);
  // As a snapshot restore does: the file is already stored, so no tab uploads it.
  await request.post('/api/elements/batch', { data: { elements: [picture] } });
  await settled(view, GREEN);
  await context.close();
});
