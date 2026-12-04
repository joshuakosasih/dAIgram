import { test, expect } from '@playwright/test';

const rect = (id, x, y) => ({ id, type: 'rectangle', x, y, width: 100, height: 60 });
const syncButton = page => page.getByRole('button', { name: 'Sync to Backend', exact: true });
const ids = async request => (await (await request.get('/api/elements')).json()).elements.map(e => e.id);

// A sync writes back what the page shows, so it is how these tests see the page.
async function sync(page) {
  await expect(syncButton(page)).toBeEnabled();
  const done = page.waitForResponse(r => r.url().endsWith('/api/elements/sync') && r.request().method() === 'POST');
  await syncButton(page).click();
  expect((await done).ok()).toBeTruthy();
}

test('the page takes a new stacking order from the server', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [rect('under', 0, 0), rect('over', 50, 20), rect('last', 300, 300)] } });
  await page.goto('/');
  await expect(syncButton(page)).toBeEnabled();
  expect((await request.post('/api/elements/order', { data: { ids: ['under'], to: 'front' } })).ok()).toBeTruthy();
  expect(await ids(request)).toEqual(['over', 'last', 'under']);
  await expect.poll(async () => { await sync(page); return ids(request); }).toEqual(['over', 'last', 'under']);
});

test('elements put on a frame stay on it in the page', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [{ id: 'fr', type: 'frame', name: 'Tab', x: 0, y: 0, width: 400, height: 300 }, rect('inside', 20, 20)] } });
  await page.goto('/');
  await expect(syncButton(page)).toBeEnabled();
  expect((await request.put('/api/elements/inside', { data: { frameId: 'fr' } })).ok()).toBeTruthy();
  await expect.poll(async () => { await sync(page); return (await (await request.get('/api/elements/inside')).json()).element.frameId; }).toBe('fr');
});
