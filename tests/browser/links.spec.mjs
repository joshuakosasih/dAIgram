import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';
import { paintedBox, settled } from './canvas-pixels.mjs';

// The frames are listed in the side panel.
test.beforeEach(({ page }) => page.addInitScript(() => localStorage.setItem('daigram-canvas-panel', 'open')));

const BLUE = [165, 216, 255]; // #a5d8ff

const frame = (id, name, x, index) => ({ ...base, id, type: 'frame', name, x, y: 0, width: 800, height: 500, index });
const scene = () => [
  frame('fa', 'Alpha', 0, 'a0'),
  { ...base, id: 'go', type: 'rectangle', x: 200, y: 150, width: 300, height: 200, backgroundColor: '#a5d8ff', frameId: 'fa', index: 'a1', link: '?element=fb' },
  frame('fb', 'Beta', 1200, 'a2'),
  { ...base, id: 'home', type: 'rectangle', x: 1400, y: 150, width: 300, height: 200, backgroundColor: '#ffc9c9', frameId: 'fb', index: 'a3', link: '?element=fa' }
];

const row = (page, name) => page.getByRole('treeitem', { name: new RegExp(`^${name}`) });
const on = (page, name) => expect(row(page, name)).toHaveAttribute('aria-selected', 'true');

async function open(page, request, elements = scene()) {
  expect((await request.post('/api/elements/sync', { data: { elements } })).ok()).toBeTruthy();
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await settled(page, BLUE);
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
  const home = await settled(page, [255, 201, 201]);
  await ctrlClick(page, home, 'Control');
  await on(page, 'Alpha');
  await page.waitForTimeout(800); // the glide settles before the keys and clicks that follow
  // With something selected Alt+Arrow belongs to Excalidraw's flowchart move.
  await page.keyboard.press('Alt+ArrowLeft');
  await page.waitForTimeout(300);
  await on(page, 'Alpha');
  const canvas = await page.locator('.excalidraw').boundingBox();
  await page.mouse.click(canvas.x + canvas.width * 0.8, canvas.y + canvas.height - 20); // empty canvas: nothing selected
  await page.keyboard.press('Alt+ArrowLeft');
  await on(page, 'Beta');
  await page.keyboard.press('Alt+ArrowLeft');
  await on(page, 'Alpha');
});

test('a link to another host is not followed, a shape on top hides the link under it, and a grouped part or a shape inside a linked one follows the link', async ({ page, request }) => {
  const elements = [
    frame('fa', 'Alpha', 0, 'a0'),
    { ...base, id: 'away', type: 'rectangle', x: 100, y: 100, width: 200, height: 100, backgroundColor: '#a5d8ff', frameId: 'fa', index: 'a1', link: 'https://other.example/?element=fb' },
    { ...base, id: 'under', type: 'rectangle', x: 400, y: 100, width: 200, height: 200, backgroundColor: '#ffec99', frameId: 'fa', index: 'a2', link: '?element=fb' },
    { ...base, id: 'over', type: 'rectangle', x: 450, y: 250, width: 100, height: 100, backgroundColor: '#b2f2bb', frameId: 'fa', index: 'a3' },
    { ...base, id: 'head', type: 'rectangle', x: 100, y: 300, width: 200, height: 60, backgroundColor: '#d0bfff', frameId: 'fa', index: 'a4', groupIds: ['card'], link: '?element=fb' },
    { ...base, id: 'row', type: 'rectangle', x: 100, y: 360, width: 200, height: 60, backgroundColor: '#ffc9c9', frameId: 'fa', index: 'a5', groupIds: ['card'] },
    { ...base, id: 'big', type: 'rectangle', x: 700, y: 100, width: 300, height: 300, backgroundColor: '#fcc2d7', frameId: 'fa', index: 'a6', link: '?element=fb' },
    { ...base, id: 'part', type: 'rectangle', x: 750, y: 150, width: 100, height: 100, backgroundColor: '#99e9f2', frameId: 'fa', index: 'a7' },
    frame('fb', 'Beta', 1200, 'a8')
  ];
  await open(page, request, elements);

  await ctrlClick(page, await paintedBox(page, [165, 216, 255]), 'Control');
  await ctrlClick(page, await paintedBox(page, [178, 242, 187]), 'Control');
  await page.waitForTimeout(300);
  await on(page, 'Alpha');
  await ctrlClick(page, await paintedBox(page, [255, 201, 201]), 'Control');
  await on(page, 'Beta');
  await page.getByRole('button', { name: '← Back' }).click();
  await on(page, 'Alpha');
  await page.waitForTimeout(800); // the glide back settles, so the box measured is where it stays
  await ctrlClick(page, await paintedBox(page, [153, 233, 242]), 'Control');
  await on(page, 'Beta');
});

test('one scroll notch during a glide stops it', async ({ page, request }) => {
  const RED = [255, 201, 201]; // #ffc9c9
  await open(page, request);
  const start = await paintedBox(page, BLUE);
  await ctrlClick(page, start, 'Control');
  await page.waitForTimeout(900);
  const arrived = await paintedBox(page, RED);
  await page.getByRole('button', { name: '← Back' }).click();
  await page.waitForTimeout(900);

  // The glide's time stands halfway until the wheel arrives, so a busy machine cannot let it finish first; frames stay real, as a
  // step racing the scroll is what is tested.
  await page.evaluate(() => {
    const now = performance.now.bind(performance), raf = window.requestAnimationFrame.bind(window), held = now();
    let wheeled = null;
    performance.now = () => held;
    window.requestAnimationFrame = callback => raf(() => callback(held + 250 + (wheeled === null ? 0 : now() - wheeled)));
    window.__wheeled = new Promise(done => window.addEventListener('wheel', () => { wheeled = now(); done(); }, { once: true }));
  });
  await ctrlClick(page, start, 'Control');
  await page.waitForTimeout(100);
  await page.mouse.wheel(0, 40);
  await page.evaluate(() => window.__wheeled);
  await page.waitForTimeout(900);
  const stopped = await paintedBox(page, RED);
  expect(stopped === null || Math.abs(stopped.left - arrived.left) > 20, 'the view stayed short of the target').toBe(true);
});

test('a link glides to its frame, and Back glides back even when pressed while it is still moving', async ({ page, request }) => {
  await open(page, request);
  await page.evaluate(() => {
    window.__lefts = [];
    const scan = () => {
      const canvas = document.querySelector('canvas.static');
      const { width, height } = canvas;
      const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
      let left = Infinity;
      for (let y = 0; y < height; y += 8) for (let x = 0; x < width; x += 8) {
        const i = (y * width + x) * 4;
        if (Math.abs(data[i] - 255) < 6 && Math.abs(data[i + 1] - 201) < 6 && Math.abs(data[i + 2] - 201) < 6) left = Math.min(left, x);
      }
      window.__lefts.push(left === Infinity ? null : left);
      window.__sampling = requestAnimationFrame(scan);
    };
    scan();
  });
  const start = await paintedBox(page, BLUE);
  await ctrlClick(page, start, 'Control');
  await on(page, 'Beta');
  await page.waitForTimeout(900);
  const lefts = await page.evaluate(() => { cancelAnimationFrame(window.__sampling); return window.__lefts.filter(l => l !== null); });
  const distinct = [...new Set(lefts)];
  expect(distinct.length, 'the frame is seen at several places on its way in').toBeGreaterThan(4);
  expect(lefts.every((l, i) => i === 0 || l <= lefts[i - 1] + 2), 'moving one way').toBe(true);

  // Back pressed while the glide is still moving is not undone by it.
  await page.getByRole('button', { name: '← Back' }).click();
  await page.waitForTimeout(900);
  const home = await paintedBox(page, BLUE);
  await ctrlClick(page, home, 'Control');
  await page.waitForTimeout(150);
  await page.getByRole('button', { name: '← Back' }).click();
  await page.waitForTimeout(900);
  const again = await paintedBox(page, BLUE);
  expect(Math.abs(again.left - home.left) + Math.abs(again.top - home.top)).toBeLessThan(4);
});
