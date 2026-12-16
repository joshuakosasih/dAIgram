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

async function open(page, request) {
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
    await open(page, request);
    const box = await painted(page, BOX);
    await page.mouse.dblclick((box.left + box.right) / 2, (box.top + box.bottom) / 2);
    await expect.poll(() => editorText(page)).toBe('API');
  });

  test('opens the label of a database at once, and a second double-click opens the same label, not a new text', async ({ page, request }) => {
    await open(page, request);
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

test.describe('double-clicking inside a see-through shape', () => {
  test.use({ viewport: { width: 1200, height: 800 } });

  test('writes the shape\'s own text, and leaves no loose text behind', async ({ page, request }) => {
    await request.delete('/api/elements/clear');
    expect((await request.post('/api/elements/batch', { data: { elements: [
      { id: 'plain', type: 'rectangle', x: 350, y: 300, width: 300, height: 200, backgroundColor: 'transparent', strokeColor: '#1971c2' },
      { id: 'oval', type: 'ellipse', x: 750, y: 300, width: 240, height: 160, backgroundColor: 'transparent', strokeColor: '#2f9e44' }
    ] } })).ok()).toBeTruthy();
    await page.goto('/');
    await expect(page.getByText('Connected')).toBeVisible();
    const scene = async () => (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted);
    for (const [id, stroke, typed] of [['plain', [25, 113, 194], 'Inside'], ['oval', [47, 158, 68], 'Round']]) {
      const box = await painted(page, stroke);
      await page.mouse.dblclick((box.left + box.right) / 2, (box.top + box.bottom) / 2);
      await expect.poll(() => editorText(page)).toBe('');
      await page.keyboard.type(typed);
      await page.keyboard.press('Escape');
      await expect.poll(async () => (await scene()).some(e => e.type === 'text' && e.text === typed)).toBe(true);
      const text = (await scene()).find(e => e.type === 'text' && e.text === typed);
      expect(text.containerId).toBe(id);
      expect((await scene()).find(e => e.id === id).boundElements?.some(b => b.id === text.id)).toBe(true);
    }
    expect((await scene()).filter(e => e.type === 'text').length).toBe(2);
  });

  test('leaves a text lying over the shape alone: that text is what opens', async ({ page, request }) => {
    await request.delete('/api/elements/clear');
    expect((await request.post('/api/elements/batch', { data: { elements: [
      { id: 'plain', type: 'rectangle', x: 350, y: 300, width: 400, height: 240, backgroundColor: 'transparent', strokeColor: '#1971c2' },
      { id: 'loose', type: 'text', x: 420, y: 400, text: 'A loose note', fontSize: 20 }
    ] } })).ok()).toBeTruthy();
    await page.goto('/');
    await expect(page.getByText('Connected')).toBeVisible();
    const box = await painted(page, [25, 113, 194]);
    await expect.poll(async () => (await (await request.get('/api/elements')).json()).elements.some(e => e.id === 'loose')).toBe(true);
    await page.mouse.dblclick(box.left + 70 + 40, box.top + 100 + 12);
    await expect.poll(() => editorText(page)).toBe('A loose note');
  });

  test('an arrow that crosses the shape does not stop it opening, away from the stroke', async ({ page, request }) => {
    await request.delete('/api/elements/clear');
    expect((await request.post('/api/elements/batch', { data: { elements: [
      { id: 'plain', type: 'rectangle', x: 400, y: 300, width: 400, height: 300, backgroundColor: 'transparent', strokeColor: '#1971c2' },
      { id: 'cross', type: 'arrow', x: 300, y: 250, width: 600, height: 400, points: [[0, 0], [600, 400]], strokeColor: '#e03131' }
    ] } })).ok()).toBeTruthy();
    await page.goto('/');
    await expect(page.getByText('Connected')).toBeVisible();
    const box = await painted(page, [25, 113, 194]);
    // Top right of the rectangle: well off the diagonal, though inside the arrow's box.
    await page.mouse.dblclick(box.right - 60, box.top + 50);
    await expect.poll(() => editorText(page)).toBe('');
    await page.keyboard.type('Away');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await (await request.get('/api/elements')).json()).elements.find(e => e.type === 'text' && e.text === 'Away')?.containerId).toBe('plain');
  });
});
