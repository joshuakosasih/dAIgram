import { test, expect } from '@playwright/test';

// As a first visit: no choice about snapping yet.
test.use({ storageState: async ({ baseURL }, use) => use({ cookies: [], origins: [{ origin: baseURL, localStorage: [{ name: 'daigram-canvas-panel', value: 'closed' }] }] }) });

const box = (id, x, y) => ({ id, type: 'rectangle', x, y, width: 160, height: 80, backgroundColor: '#ffffff', fillStyle: 'solid' });

async function open(page, request) {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [box('a', 100, 200), box('b', 400, 320)] } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1000);
}

const settings = page => page.getByRole('button', { name: 'Settings', exact: true }).click();
const item = (page, name) => page.getByRole('menuitemcheckbox', { name });
const checked = async (page) => {
  await settings(page);
  const state = [await item(page, 'Snap to objects').getAttribute('aria-checked'), await item(page, 'Snap to grid').getAttribute('aria-checked')];
  await page.keyboard.press('Escape');
  return state;
};

// Drags box b by its top edge until it is 4px short of lining up with box a's left side, and says where it came to rest.
async function dragNear(page, request) {
  const canvas = await page.locator('canvas.interactive').boundingBox();
  await page.mouse.move(canvas.x + 440, canvas.y + 340);
  await page.mouse.down();
  await page.mouse.move(canvas.x + 144, canvas.y + 340, { steps: 10 });
  await page.mouse.up();
  let at;
  await expect.poll(async () => (at = (await (await request.get('/api/elements/b')).json()).element).x).toBeLessThan(200);
  return at;
}

test('a dragged shape lines up with another by default', async ({ page, request }) => {
  await open(page, request);
  expect(await checked(page)).toEqual(['true', 'false']);
  expect((await dragNear(page, request)).x).toBe(100);
});

test('snapping turned off stays off after a reload, and a shape stays where it is put', async ({ page, request }) => {
  await open(page, request);
  await settings(page);
  await item(page, 'Snap to objects').click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1000);
  expect(await checked(page)).toEqual(['false', 'false']);
  expect((await dragNear(page, request)).x).toBe(104);
});

test('the grid replaces object snapping, is remembered, and the keys of the editor change the menu too', async ({ page, request }) => {
  await open(page, request);
  await settings(page);
  await item(page, 'Snap to grid').click();
  expect(await checked(page)).toEqual(['false', 'true']);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1000);
  expect(await checked(page)).toEqual(['false', 'true']);
  expect((await dragNear(page, request)).x % 20).toBe(0);
  await page.keyboard.press('Alt+s');
  await expect.poll(() => checked(page)).toEqual(['true', 'false']);
});
