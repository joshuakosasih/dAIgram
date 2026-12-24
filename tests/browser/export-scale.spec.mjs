import { test, expect } from '@playwright/test';

const size = png => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

test('a browser PNG export honours the scale', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [{ id: 'a', type: 'rectangle', x: 100, y: 100, width: 200, height: 100 }] } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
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

  await request.post('/api/elements/batch', { data: { elements: [{ id: 'far', type: 'rectangle', x: 20000, y: 100, width: 200, height: 100 }] } });
  await page.waitForTimeout(1500);
  expect((await render(1)).width).toBe(8192);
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
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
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

const openExport = async page => {
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: /Export/ }).click();
  return page.getByRole('dialog', { name: 'Export and share' });
};

test('opening the dialog on an untouched page writes nothing, though the page tidied the scene', async ({ page, request }) => {
  // A subtext stored away from its shape: the page moves it on load, so its scene differs from the server's.
  const element = { angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, updated: 1, link: null, locked: false, boundElements: [] };
  await request.post('/api/elements/sync', { data: { elements: [
    { ...element, id: 's', type: 'rectangle', x: 0, y: 100, width: 200, height: 100 },
    { ...element, id: 'st', type: 'text', x: 900, y: 600, width: 60, height: 20, text: 'sub', originalText: 'sub', fontSize: 16, fontFamily: 5, textAlign: 'center', verticalAlign: 'top', containerId: null, autoResize: true, lineHeight: 1.25, customData: { subtextOf: 's' } }
  ] } });
  let syncs = 0;
  page.on('request', r => { if (r.url().endsWith('/api/elements/sync')) syncs++; });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  const dialog = await openExport(page);
  await expect(dialog.getByRole('img').first()).toBeVisible();
  await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Download' }).click()]);
  expect(syncs).toBe(0);
  await request.post('/api/elements/sync', { data: { elements: [] } });
});

test('opening the dialog in the middle of a line keeps what an agent just added', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [{ id: 'a', type: 'rectangle', x: 0, y: 100, width: 100, height: 100 }] } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  await page.mouse.click(700, 700);
  await page.keyboard.press('l');
  await page.mouse.click(600, 500);
  await page.mouse.move(800, 550);
  await page.mouse.click(800, 550);
  await page.mouse.move(850, 600);
  await request.post('/api/elements/batch', { data: { elements: [{ id: 'agent', type: 'rectangle', x: 300, y: 100, width: 100, height: 100 }] } });
  const ids = async () => (await (await request.get('/api/elements')).json()).elements.map(e => e.id);
  const dialog = await openExport(page);
  await expect(dialog.getByRole('img').first()).toBeVisible();
  await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Download' }).click()]);
  expect(await ids()).toContain('agent');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(3000);
  expect(await ids()).toContain('agent');
  await request.post('/api/elements/sync', { data: { elements: [] } });
});

test('a watermark typed in the export dialog is on the picture, from the server and from the tab', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [{ id: 'a', type: 'rectangle', x: 100, y: 100, width: 300, height: 100 }] } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);

  const render = async data => (await (await request.post('/api/export/image', { data: { renderer: 'browser', ...data } })).json()).data;
  const plain = size(Buffer.from(await render({ format: 'png' }), 'base64'));
  const marked = size(Buffer.from(await render({ format: 'png', watermark: 'Draft' }), 'base64'));
  expect(marked).toEqual({ width: plain.width, height: plain.height + 24 });
  expect(await render({ format: 'svg', watermark: 'Draft' })).toContain('>Draft</text>');

  await page.getByRole('button', { name: 'File' }).click();
  await page.getByRole('menuitem', { name: /Export/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Export and share' });
  await dialog.getByRole('radio', { name: 'SVG' }).check();
  await dialog.getByRole('textbox', { name: 'Watermark' }).fill('Draft');
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Download' }).click()]);
  const { readFileSync } = await import('node:fs');
  expect(readFileSync(await download.path(), 'utf8')).toContain('>Draft</text>');
});

test('the tab paints a see-through background once, under its picture and around it', async ({ page }) => {
  const { build } = await import('esbuild');
  const built = await build({ entryPoints: ['frontend/src/utils/watermarkPng.ts'], bundle: true, write: false, format: 'iife', globalName: 'drawn' });
  await page.goto('/');
  await page.addScriptTag({ content: built.outputFiles[0].text });
  const alphas = await page.evaluate(async () => {
    const picture = new OffscreenCanvas(20, 20);
    const background = 'rgba(255, 0, 0, 0.5)';
    Object.assign(picture.getContext('2d'), { fillStyle: background }).fillRect(0, 0, 20, 20);
    const marked = await window.drawn.watermarkPng(await picture.convertToBlob(), 'A line wider than the picture', { scale: 1, background, dark: false });
    const image = await createImageBitmap(marked);
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
    context.drawImage(image, 0, 0);
    // In the picture, beside it and under it.
    return [[5, 5], [image.width - 2, 2], [2, image.height - 2]].map(([x, y]) => context.getImageData(x, y, 1, 1).data[3]);
  });
  for (const alpha of alphas) expect(Math.abs(alpha - 128)).toBeLessThanOrEqual(1);
});
