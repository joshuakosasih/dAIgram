import { test, expect } from '@playwright/test';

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
