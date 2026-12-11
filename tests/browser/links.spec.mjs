import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';
import { paintedBox } from './canvas-pixels.mjs';

const BLUE = [165, 216, 255]; // #a5d8ff

const frame = (id, name, x, index) => ({ ...base, id, type: 'frame', name, x, y: 0, width: 800, height: 500, index });
const scene = () => [
  frame('fa', 'Alpha', 0, 'a0'),
  { ...base, id: 'go', type: 'rectangle', x: 200, y: 150, width: 300, height: 200, backgroundColor: '#a5d8ff', frameId: 'fa', index: 'a1', link: '?element=fb' },
  frame('fb', 'Beta', 1200, 'a2'),
  { ...base, id: 'home', type: 'rectangle', x: 1400, y: 150, width: 300, height: 200, backgroundColor: '#ffc9c9', frameId: 'fb', index: 'a3', link: '?element=fa' }
];

const tab = (page, name) => page.getByRole('tab', { name: new RegExp(`^${name}`) });
const on = (page, name) => expect(tab(page, name)).toHaveAttribute('aria-selected', 'true');

async function open(page, request) {
  expect((await request.post('/api/elements/sync', { data: { elements: scene() } })).ok()).toBeTruthy();
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await expect.poll(() => paintedBox(page, BLUE)).not.toBeNull();
}

async function ctrlClick(page, box, key) {
  await page.keyboard.down(key);
  await page.mouse.click((box.left + box.right) / 2, (box.top + box.bottom) / 2);
  await page.keyboard.up(key);
}

for (const key of ['Control', 'Meta']) {
  test(`${key}+click on a linked node jumps to its frame, and Back returns`, async ({ page, request }) => {
    await open(page, request);
    await on(page, 'Alpha');
    await ctrlClick(page, await paintedBox(page, BLUE), key);
    await on(page, 'Beta');
    await page.locator('.link-back').click();
    await on(page, 'Alpha');
    await expect(page.locator('.link-back')).toHaveCount(0);
  });
}

test('a plain click only selects the node, and Alt+Left goes back through two jumps', async ({ page, request }) => {
  await open(page, request);
  const box = await paintedBox(page, BLUE);
  await page.mouse.click((box.left + box.right) / 2, (box.top + box.bottom) / 2);
  await on(page, 'Alpha');
  await expect(page.locator('.link-back')).toHaveCount(0);
  await ctrlClick(page, box, 'Control');
  await on(page, 'Beta');
  const home = await paintedBox(page, [255, 201, 201]);
  await ctrlClick(page, home, 'Control');
  await on(page, 'Alpha');
  await page.keyboard.press('Alt+ArrowLeft');
  await on(page, 'Beta');
  await page.keyboard.press('Alt+ArrowLeft');
  await on(page, 'Alpha');
});
