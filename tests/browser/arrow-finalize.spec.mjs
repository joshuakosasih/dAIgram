import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';

const shape = (id, x, y, index) => ({
  ...base, id, type: 'rectangle', x, y, width: 160, height: 100, backgroundColor: '#a5d8ff', index,
});

// Screen boxes of the two rectangles, found by their fill colour on the canvas.
async function findShapes(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('canvas.static');
    const { width, height } = canvas;
    const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    const origin = canvas.getBoundingClientRect();
    const scale = width / origin.width;
    const hits = [];
    for (let y = 0; y < height; y += 2) {
      for (let x = 0; x < width; x += 2) {
        const i = (y * width + x) * 4;
        if (Math.abs(data[i] - 165) < 6 && Math.abs(data[i + 1] - 216) < 6 && Math.abs(data[i + 2] - 255) < 6) hits.push([x, y]);
      }
    }
    if (!hits.length) return null;
    const middle = (Math.min(...hits.map(p => p[0])) + Math.max(...hits.map(p => p[0]))) / 2;
    const box = pick => {
      const xs = pick.map(p => p[0]);
      const ys = pick.map(p => p[1]);
      return {
        left: origin.left + Math.min(...xs) / scale, right: origin.left + Math.max(...xs) / scale,
        top: origin.top + Math.min(...ys) / scale, bottom: origin.top + Math.max(...ys) / scale,
      };
    };
    return { A: box(hits.filter(p => p[0] < middle)), B: box(hits.filter(p => p[0] >= middle)) };
  });
}

async function openCanvas(page, request) {
  const response = await request.post('/api/elements/sync', {
    data: { elements: [shape('A', 100, 100, 'a0'), shape('B', 500, 300, 'a1')] },
  });
  expect(response.ok()).toBeTruthy();
  await page.goto('/');
  const syncButton = page.getByRole('button', { name: 'Sync to Backend', exact: true });
  await expect(syncButton).toBeEnabled();
  await expect.poll(() => findShapes(page)).not.toBeNull();
  const { A, B } = await findShapes(page);
  const { width, height } = page.viewportSize();
  await page.mouse.click(width - 100, height - 40); // empty canvas, gives it focus
  // Points on the borders: the arrow tool ignores clicks in the middle of a filled shape.
  const middle = box => (box.top + box.bottom) / 2;
  return {
    start: [A.right + 1, middle(A)],
    end: [B.left - 1, middle(B)],
    away: [B.right + 120, B.bottom + 150],
    // The arrows as the server holds them after a manual sync: what an AI collaborator reads.
    async arrows() {
      await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/api/elements/sync') && r.ok()),
        syncButton.click(),
      ]);
      const { elements } = await (await request.get('/api/elements')).json();
      return elements.filter(e => e.type === 'arrow' && !e.isDeleted);
    },
    selected: async () => (await (await request.get('/api/selection')).json()).selectedElementIds,
  };
}

const tool = (page, name) => page.getByTestId(`toolbar-${name}`);
const click = async (page, [x, y]) => {
  await page.mouse.move(x, y, { steps: 3 });
  await page.mouse.click(x, y);
};
// Click, move towards the target, click on it.
async function twoClicks(page, from, to) {
  await click(page, from);
  await page.mouse.move(to[0] - 60, to[1] - 30, { steps: 6 });
  await click(page, to);
}
// Two animation frames: whatever a click was going to change in the app has happened by then.
const afterRender = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));

async function expectFinished(scene, { bound = true } = {}) {
  const arrows = await scene.arrows();
  expect(arrows).toHaveLength(1);
  const [arrow] = arrows;
  expect(arrow.points).toHaveLength(2);
  expect(arrow.startBinding?.elementId ?? null).toBe(bound ? 'A' : null);
  expect(arrow.endBinding?.elementId ?? null).toBe(bound ? 'B' : null);
  await expect.poll(() => scene.selected()).toEqual([arrow.id]);
  return arrow;
}

test('two clicks finish the arrow: bound to both shapes, selected, back to the selection tool', async ({ page, request }) => {
  const scene = await openCanvas(page, request);
  await page.keyboard.press('a');
  await expect(tool(page, 'arrow')).toBeChecked();
  await twoClicks(page, scene.start, scene.end);

  await expect(tool(page, 'selection')).toBeChecked();
  const finished = await expectFinished(scene);

  // No rubber band: moving the pointer afterwards must not change the arrow.
  await page.mouse.move(...scene.away, { steps: 6 });
  const later = await expectFinished(scene);
  expect(later.points).toEqual(finished.points);
});

test('two clicks work without pausing between them', async ({ page, request }) => {
  const scene = await openCanvas(page, request);
  await page.keyboard.press('a');
  await page.mouse.move(...scene.start);
  await page.mouse.click(...scene.start);
  await page.mouse.move(...scene.end, { steps: 3 });
  await page.mouse.click(...scene.end);
  await page.mouse.move(scene.end[0] + 5, scene.end[1] + 5);
  await expect(tool(page, 'selection')).toBeChecked();
  await expectFinished(scene);
});

test('click-and-drag still draws and binds the arrow as before', async ({ page, request }) => {
  const scene = await openCanvas(page, request);
  await page.keyboard.press('a');
  await page.mouse.move(...scene.start, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(scene.end[0] - 60, scene.end[1] - 20, { steps: 8 });
  await page.mouse.move(...scene.end, { steps: 3 });
  await page.mouse.up();
  await expect(tool(page, 'selection')).toBeChecked();
  await expectFinished(scene);
});

test('Shift on the second click keeps drawing a multi-point arrow', async ({ page, request }) => {
  const scene = await openCanvas(page, request);
  const corner = [scene.end[0] - 80, scene.start[1]];
  await page.keyboard.press('a');
  await click(page, scene.start);
  await page.mouse.move(...corner, { steps: 6 });
  await page.keyboard.down('Shift');
  await page.mouse.click(...corner);
  await page.keyboard.up('Shift');
  await afterRender(page);
  await expect(tool(page, 'arrow')).toBeChecked();

  await page.mouse.move(...scene.end, { steps: 6 });
  await page.mouse.click(...scene.end);
  await afterRender(page);
  await expect(tool(page, 'arrow')).toBeChecked();
  await page.keyboard.press('Enter');

  await expect(tool(page, 'selection')).toBeChecked();
  const arrows = await scene.arrows();
  expect(arrows).toHaveLength(1);
  expect(arrows[0].points).toHaveLength(3);
  expect(arrows[0].startBinding?.elementId).toBe('A');
  expect(arrows[0].endBinding?.elementId).toBe('B');
});

test('clicking on empty canvas makes a plain two-point arrow', async ({ page, request }) => {
  const scene = await openCanvas(page, request);
  await page.keyboard.press('a');
  await twoClicks(page, [900, 200], [1100, 320]);
  await expect(tool(page, 'selection')).toBeChecked();
  await expectFinished(scene, { bound: false });
});

test('a locked arrow tool stays active for the next arrow', async ({ page, request }) => {
  const scene = await openCanvas(page, request);
  await page.keyboard.press('a');
  await page.keyboard.press('q');
  await twoClicks(page, scene.start, scene.end);
  await expectFinished(scene);
  await expect(tool(page, 'arrow')).toBeChecked();
});

test('elbow arrows end up finished and bound (Excalidraw finishes these itself; guards against a double finish)', async ({ page, request }) => {
  const scene = await openCanvas(page, request);
  await page.keyboard.press('a');
  await page.getByTitle('Elbow arrow').click();
  await twoClicks(page, scene.start, scene.end);
  await expect(tool(page, 'selection')).toBeChecked();
  const arrows = await scene.arrows();
  expect(arrows).toHaveLength(1);
  expect(arrows[0].elbowed).toBe(true);
  expect(arrows[0].startBinding?.elementId).toBe('A');
  expect(arrows[0].endBinding?.elementId).toBe('B');
});

test('the line tool is untouched: two clicks keep it in multi-point mode', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.mouse.click(1150, 860);
  await page.keyboard.press('l');
  await twoClicks(page, [300, 300], [600, 450]);
  await afterRender(page);
  await expect(tool(page, 'line')).toBeChecked();
});

test('undo removes the whole arrow in one step, like a drawn-by-drag arrow', async ({ page, request }) => {
  const scene = await openCanvas(page, request);
  await page.keyboard.press('a');
  await twoClicks(page, scene.start, scene.end);
  await expectFinished(scene);
  await page.locator('.excalidraw').focus(); // the sync click moved focus; Excalidraw only reads keys inside its container
  await page.keyboard.press('Control+z');
  // One step takes the arrow away (and its selection); two steps would first leave it selected without bindings.
  await expect.poll(() => scene.selected()).toEqual([]);
});

test('one click-click gesture syncs the finished arrow once, with no intermediate states', async ({ page, request }) => {
  const scene = await openCanvas(page, request);
  const syncs = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/api/elements/sync')) syncs.push(r.postDataJSON());
  });
  await page.keyboard.press('a');
  await twoClicks(page, scene.start, scene.end);
  await expect.poll(() => syncs.length, { timeout: 8000 }).toBeGreaterThan(0);
  await page.waitForTimeout(2500); // longer than the auto-sync debounce (1.2 s): a second sync would show up
  expect(syncs).toHaveLength(1);
  const arrows = syncs[0].changes.upserts.map(u => u.element).filter(e => e.type === 'arrow');
  expect(arrows).toHaveLength(1);
  expect(arrows[0].points).toHaveLength(2);
  expect(arrows[0].startBinding?.elementId).toBe('A');
  expect(arrows[0].endBinding?.elementId).toBe('B');
});

test.describe('touch', () => {
  test.use({ hasTouch: true });

  test('two taps are left to Excalidraw: no zero-length arrow is forced', async ({ page, request }) => {
    const scene = await openCanvas(page, request);
    // A touch device starts locked; drawing needs Edit.
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.mouse.click(900, 600); // keyboard shortcuts are scoped to the editor
    await page.keyboard.press('a');
    await page.touchscreen.tap(...scene.start);
    await page.touchscreen.tap(...scene.end);
    await afterRender(page);
    await expect(tool(page, 'arrow')).toBeChecked();
  });
});
