import { test, expect } from '@playwright/test';
import { paintedBox } from './canvas-pixels.mjs';

const BOX = [165, 216, 255];
const DATABASE = [153, 233, 242];

// A box, and a database drawn as its pieces: a filled body and lid with a see-through rectangle on top that holds the label.
async function draw(request) {
  const response = await request.post('/api/elements/batch', { data: { elements: [
    { id: 'api', type: 'rectangle', x: 350, y: 400, width: 160, height: 80, backgroundColor: '#a5d8ff', fillStyle: 'solid', label: { text: 'API' } },
    { id: 'db:body', type: 'rectangle', x: 700, y: 400, width: 160, height: 100, backgroundColor: '#99e9f2', fillStyle: 'solid', groupIds: ['db:shape'] },
    { id: 'db:lid', type: 'ellipse', x: 700, y: 385, width: 160, height: 30, backgroundColor: '#99e9f2', fillStyle: 'solid', groupIds: ['db:shape'] },
    { id: 'db', type: 'rectangle', x: 700, y: 400, width: 160, height: 100, backgroundColor: 'transparent', strokeColor: 'transparent', groupIds: ['db:shape'], label: { text: 'Orders DB' } },
  ] } });
  expect(response.ok()).toBeTruthy();
}

const editorText = (page) => page.evaluate(() => document.querySelector('textarea.excalidraw-wysiwyg')?.value ?? null);

async function openLowered(page, request) {
  await request.delete('/api/elements/clear');
  await draw(request);
  await page.goto('/');
  await expect(page.getByText('Connected')).toBeVisible();
}

const painted = async (page, color) => {
  await expect.poll(() => paintedBox(page, color)).not.toBeNull();
  return paintedBox(page, color);
};

test.describe('double-clicking a drawn shape', () => {
  test.use({ viewport: { width: 1200, height: 800 } });

  test('opens the label of a box at once', async ({ page, request }) => {
    await openLowered(page, request);
    const box = await painted(page, BOX);
    await page.mouse.dblclick((box.left + box.right) / 2, (box.top + box.bottom) / 2);
    await expect.poll(() => editorText(page)).toBe('API');
  });

  test('opens the label of a database at once, not only on the second double-click', async ({ page, request }) => {
    await openLowered(page, request);
    const box = await painted(page, DATABASE);
    await page.mouse.dblclick((box.left + box.right) / 2, (box.top + box.bottom) / 2);
    await expect.poll(() => editorText(page)).toBe('Orders DB');
  });

  test('a second double-click inside the group opens the same label, not a new text', async ({ page, request }) => {
    await openLowered(page, request);
    const box = await painted(page, DATABASE);
    const [x, y] = [(box.left + box.right) / 2, (box.top + box.bottom) / 2];
    await page.mouse.dblclick(x, y);
    await expect.poll(() => editorText(page)).toBe('Orders DB');
    await page.keyboard.press('Escape');
    await expect.poll(() => editorText(page)).toBeNull();
    await page.mouse.dblclick(x, y);
    await expect.poll(() => editorText(page)).toBe('Orders DB');
    expect(await page.locator('textarea.excalidraw-wysiwyg').count()).toBe(1);
  });
});
