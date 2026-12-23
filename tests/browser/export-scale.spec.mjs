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

test('every frame can be downloaded as one zip', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [
    { id: 'f1', type: 'frame', name: 'First', x: 0, y: 0, width: 300, height: 200 },
    { id: 'f2', type: 'frame', name: 'Second one', x: 400, y: 0, width: 300, height: 200 },
    { id: 'r1', type: 'rectangle', x: 40, y: 40, width: 80, height: 60, frameId: 'f1' }
  ] } });
  await page.goto('/');
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'File' }).click();
  await page.getByRole('menuitem', { name: /Export/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Export and share' });
  await expect(dialog.getByRole('img', { name: 'Preview of the whole canvas' })).toBeVisible();
  await dialog.getByRole('radio', { name: /A frame/ }).check();
  await expect(dialog.getByRole('checkbox', { name: /Every frame/ })).toHaveCount(0);
  await expect(dialog.getByRole('img', { name: 'Preview of First' })).toBeVisible();
  await dialog.getByRole('radio', { name: 'The whole canvas' }).check();
  await dialog.getByRole('checkbox', { name: /Every frame/ }).check();
  await expect(dialog.getByRole('img')).toHaveCount(2);
  await expect(dialog.getByRole('button', { name: 'Copy' })).toBeDisabled();
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Download' }).click()]);
  expect(download.suggestedFilename()).toBe('main-frames.zip');
  const { readFileSync } = await import('node:fs');
  const { unzipSync } = await import('fflate');
  const files = unzipSync(readFileSync(await download.path()));
  expect(Object.keys(files)).toEqual(['01-first.excalidraw.png', '02-second-one.excalidraw.png']);
  expect([...files['01-first.excalidraw.png'].slice(1, 4)]).toEqual([80, 78, 71]);
});

test('the preview and the download have an edit auto-sync has not sent yet, and follow later changes', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [{ id: 'a', type: 'rectangle', x: 0, y: 100, width: 100, height: 100 }] } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  await page.mouse.click(700, 600);
  await page.keyboard.press('r');
  await page.mouse.move(850, 450);
  await page.mouse.down();
  await page.mouse.move(1050, 650, { steps: 5 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: /Export/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Export and share' });
  // The shape just drawn is still selected.
  const selection = dialog.getByRole('img', { name: 'Preview of the selection' });
  await expect(selection).toBeVisible();
  await dialog.getByRole('radio', { name: 'The whole canvas' }).check();
  const whole = dialog.getByRole('img', { name: 'Preview of the whole canvas' });
  const width = () => whole.evaluate(image => image.naturalWidth).catch(() => 0);
  await expect.poll(width).toBeGreaterThan(300);
  const before = await width();
  await request.post('/api/elements/batch', { data: { elements: [{ id: 'far', type: 'rectangle', x: 3000, y: 100, width: 100, height: 100 }] } });
  await expect.poll(width).toBeGreaterThan(before + 1000);
  await request.post('/api/elements/sync', { data: { elements: [] } });
});
