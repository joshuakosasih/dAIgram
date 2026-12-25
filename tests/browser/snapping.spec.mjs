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

test('the canvas menu of the editor changes the remembered choice', async ({ page, request }) => {
  await open(page, request);
  await page.mouse.click(900, 600, { button: 'right' });
  await page.locator('.context-menu [data-testid="gridMode"]').click();
  await expect.poll(() => checked(page)).toEqual(['false', 'true']);
  expect(await page.evaluate(() => localStorage.getItem('daigram-snap'))).toBe('grid');
  await page.locator('canvas.interactive').click({ position: { x: 900, y: 600 } });
  await page.keyboard.press("Control+'");
  await expect.poll(() => checked(page)).toEqual(['false', 'false']);
});

const stored = page => page.evaluate(() => localStorage.getItem('daigram-snap'));

test('clearing the canvas with the keys of the editor leaves the choice alone', async ({ page, request }) => {
  await open(page, request);
  await page.mouse.click(900, 600);
  await page.keyboard.press('Control+Delete');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.waitForTimeout(500);
  expect(await checked(page)).toEqual(['true', 'false']);
  expect(await stored(page)).toBeNull();
});

test('a dropped drawing does not bring its own snapping', async ({ page, request }) => {
  await open(page, request);
  await settings(page);
  await item(page, 'Snap to grid').click();
  for (const gridModeEnabled of [false, undefined]) {
    const file = JSON.stringify({ type: 'excalidraw', version: 2, elements: [], appState: { gridModeEnabled }, files: {} });
    await page.evaluate((text) => {
      const data = new DataTransfer();
      data.items.add(new File([text], 'x.excalidraw', { type: 'application/json' }));
      document.querySelector('canvas.interactive').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data, clientX: 600, clientY: 500 }));
    }, file);
    await page.waitForTimeout(800);
    expect(await checked(page)).toEqual(['false', 'true']);
    expect(await stored(page)).toBe('grid');
  }
});
