import { test, expect } from '@playwright/test';
import { paintedBox, settled } from './canvas-pixels.mjs';

const rect = (id, x, y) => ({ id, type: 'rectangle', x, y, width: 200, height: 80, version: 1, versionNonce: 1, isDeleted: false });
const zoom = async page => Number((await page.getByText(/^\d+%$/).first().textContent()).replace('%', ''));

async function openWith(page, request, elements) {
  const response = await request.post('/api/elements/sync', { data: { elements } });
  expect(response.ok()).toBeTruthy();
  await page.goto('/');
  await expect(page.getByText('Connected')).toBeVisible();
}

test.describe('a canvas opened with content past the screen', () => {
  test.use({ viewport: { width: 1200, height: 800 } });

  test('is zoomed out to show all of it', async ({ page, request }) => {
    await openWith(page, request, [rect('near', 0, 0), rect('far', 3000, 1800)]);
    await expect.poll(() => zoom(page)).toBeLessThan(100);
  });

  test('is left at full size when it already fits', async ({ page, request }) => {
    await openWith(page, request, [rect('a', 0, 0), rect('b', 400, 200)]);
    await expect.poll(() => zoom(page)).toBe(100);
  });
});

const red = [255, 0, 0];
const filled = (id, x, y) => ({ ...rect(id, x, y), backgroundColor: '#ff0000', fillStyle: 'solid', strokeColor: '#ff0000' });
const frame = (id, x, y) => ({ ...rect(id, x, y), type: 'frame', width: 400, height: 300, name: id });

for (const [screen, use] of [['a phone', { viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true }], ['a wide screen', { viewport: { width: 1200, height: 800 } }]]) {
  test.describe(`a canvas with frames drawn away from the origin, on ${screen}`, () => {
    test.use(use);

    test('opens on the drawing, not on a blank page', async ({ page, request }) => {
      const elements = [frame('f', 2900, 1900), { ...filled('a', 3000, 2000), frameId: 'f' }];
      await request.post('/api/elements/sync', { data: { elements } });
      await page.goto('/');
      const shape = await settled(page, red);
      expect(shape.left).toBeGreaterThanOrEqual(0);
      expect(shape.right).toBeLessThanOrEqual(use.viewport.width);
      // A small drawing is not blown up past full size.
      expect(shape.right - shape.left).toBeLessThanOrEqual(202);
    });
  });
}

test('a canvas with frames that already shows some of them keeps its view', async ({ page, request }) => {
  await openWith(page, request, [frame('f', 0, 0), filled('a', 100, 100), frame('g', 3000, 1800)]);
  await settled(page, red);
  await expect.poll(() => zoom(page)).toBe(100);
  expect((await paintedBox(page, red)).right).toBeGreaterThan(250);
});
