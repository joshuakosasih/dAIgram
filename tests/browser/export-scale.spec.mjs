import { test, expect } from '@playwright/test';

const size = png => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

test('a browser PNG export honours the scale', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [{ id: 'a', type: 'rectangle', x: 100, y: 100, width: 200, height: 100 }] } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  const render = async scale => {
    const res = await request.post('/api/export/image', { data: { format: 'png', renderer: 'browser', scale } });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    return size(Buffer.from(body.data, 'base64'));
  };
  const one = await render(1);
  const two = await render(2);
  expect(two.width).toBe(one.width * 2);
  expect(two.height).toBe(one.height * 2);
});
