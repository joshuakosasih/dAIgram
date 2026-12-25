import { test, expect } from '@playwright/test';
import { shapeElements } from '../../dist/core/shapes.js';

const evidence = { grade: 'cited', file: 'src/a b/pay.ts', lines: [5, 7], commit: 'a1b2c3d4', quote: 'pay()' };
const rect = { id: 'a', type: 'rectangle', x: 100, y: 200, width: 160, height: 80, customData: { evidence } };
const plain = { id: 'p', type: 'rectangle', x: 100, y: 400, width: 160, height: 80 };
const arrow = { id: 'ar', type: 'arrow', x: 400, y: 300, width: 200, height: 0, points: [[0, 0], [200, 0]], customData: { evidence: { grade: 'parsed', file: 'db/001.sql' } } };
const TEMPLATE = 'https://example.test/blob/{commit}/{file}#L{start}-L{end}';
const URL_OF_RECT = 'https://example.test/blob/a1b2c3d4/src/a%20b/pay.ts#L5-L7';

const altClick = async (page, x, y) => {
  await page.keyboard.down('Alt');
  await page.mouse.click(x, y);
  await page.keyboard.up('Alt');
};
const opened = page => page.evaluate(() => window.opened.map(call => call[0]));
const add = (request, elements) => request.post('/api/elements/batch', { data: { elements } });

async function open(page, request, urlTemplate) {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [rect, plain, arrow] } });
  await page.route('**/api/evidence', route => route.fulfill({ json: { urlTemplate } }));
  await page.addInitScript(() => { window.opened = []; window.open = (...args) => { window.opened.push(args); return null; }; });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
}

test('an element with evidence has a badge that links to the source, and the card offers it too', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  await expect(page.locator('.evidence-badge')).toHaveCount(2);
  await page.getByRole('button', { name: 'Evidence: cited · src/a b/pay.ts:5-7' }).click();
  const card = page.getByRole('dialog', { name: 'Evidence' });
  await expect(card.getByRole('link', { name: 'Open source' })).toHaveAttribute('href', URL_OF_RECT);
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
});

test('Alt and a click opens the source of a shape, and is an ordinary click on one with none', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  await altClick(page, 180, 292);
  expect(await page.evaluate(() => window.opened)).toEqual([[URL_OF_RECT, '_blank', 'noopener']]);
  await altClick(page, 180, 452);
  await expect(page.getByRole('group', { name: 'Element actions' }), 'the plain box is selected').toBeVisible();
  expect(await opened(page)).toHaveLength(1);
});

test('the badge follows the canvas when it is scrolled', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  const badge = page.locator('.evidence-badge').first();
  const before = await badge.boundingBox();
  await page.mouse.move(700, 500);
  await page.mouse.wheel(0, 120);
  await expect.poll(async () => (await badge.boundingBox()).y).toBeLessThan(before.y - 80);
});

test('the badge of a labelled arrow leaves its label uncovered', async ({ page, request }) => {
  await open(page, request, null);
  const badge = page.getByRole('button', { name: 'Evidence: parsed · db/001.sql' });
  const bare = await badge.boundingBox();
  await request.post('/api/elements/batch', { data: { elements: [{ ...arrow, id: 'named', y: 500, label: { text: 'SQL' }, customData: { evidence: { grade: 'inferred' } } }] } });
  const named = page.getByRole('button', { name: 'Evidence: inferred' });
  await expect(named).toBeVisible();
  const box = await named.boundingBox();
  expect(box.x + box.width / 2, 'right of the middle, past the label').toBeGreaterThan(bare.x + bare.width / 2 + 8);
});

test('with no address a badge shows the card of its element, an arrow too, and no address is offered', async ({ page, request }) => {
  await open(page, request, null);
  await page.getByRole('button', { name: 'Evidence: parsed · db/001.sql' }).click();
  const card = page.getByRole('dialog', { name: 'Evidence' });
  await expect(card).toContainText('db/001.sql');
  await expect(card.getByRole('link', { name: 'Open source' })).toHaveCount(0);
  await page.mouse.click(1000, 700);
  await expect(card).toHaveCount(0);
});

test('an address that asks for lines is not made up for evidence that has none', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  await expect(page.getByRole('button', { name: 'Evidence: parsed · db/001.sql' })).toBeVisible();
});

test('Alt and a drag duplicates a shape with evidence and opens nothing', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  await page.keyboard.down('Alt');
  await page.mouse.move(180, 252); // its edge: a see-through shape is grabbed by its outline
  await page.mouse.down();
  await page.mouse.move(700, 500, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await page.getByRole('button', { name: 'Save now', exact: true }).click();
  await page.waitForTimeout(700);
  const all = (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted);
  expect(all.filter(e => e.type === 'rectangle').length, 'the box was copied').toBe(3);
  expect(await opened(page)).toEqual([]);
});

test('a selected shape\'s badge moves clear of its corner, which can still be dragged to resize it', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  const badge = page.locator('.evidence-badge').first();
  const corner = await badge.boundingBox();
  const [x, y] = [corner.x + corner.width / 2, corner.y + corner.height / 2];
  await page.mouse.click(180, 252);
  await expect.poll(async () => (await badge.boundingBox()).x).toBeLessThan(corner.x - 20);
  const widthOf = async () => (await (await request.get('/api/elements')).json()).elements.find(e => e.id === 'a').width;
  const before = await widthOf();
  await page.mouse.move(x + 4, y + 4);
  await page.mouse.down();
  await page.mouse.move(x + 64, y + 4, { steps: 5 });
  await page.mouse.up();
  await expect.poll(widthOf).toBeGreaterThan(before + 30);
});

test('a selected arrow with evidence can still be bent by its middle', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  await add(request, [{ id: 'bend', type: 'arrow', x: 300, y: 450, width: 300, height: 0, points: [[0, 0], [300, 0]], customData: { evidence: { grade: 'inferred' } } }]);
  await page.waitForTimeout(800);
  const badge = await page.getByRole('button', { name: 'Evidence: inferred' }).boundingBox();
  const [x, y] = [badge.x + badge.width / 2, badge.y + badge.height / 2];
  await page.mouse.click(x - 100, y);
  await page.waitForTimeout(500);
  await page.mouse.move(x - 5, y, { steps: 5 });
  await page.mouse.move(x, y, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(x, y + 100, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await (await request.get('/api/elements')).json()).elements.find(e => e.id === 'bend').points.length).toBe(3);
});

test('the card is over the editor\'s controls, and does not come back with an element brought back by undo', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  const side = { ...rect, id: 'side', x: 130, y: 400 };
  await add(request, [side]);
  await expect(page.locator('.evidence-badge')).toHaveCount(3);
  // Selecting opens the format panel at the left, where this card goes too.
  await page.mouse.click(180, 252);
  await page.locator('.evidence-badge').last().click();
  const card = page.getByRole('dialog', { name: 'Evidence' });
  const box = await card.boundingBox();
  const panel = await page.locator('.App-menu__left').boundingBox();
  expect(box.x, 'the card and the panel overlap').toBeLessThan(panel.x + panel.width);
  expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.evidence-card'), [box.x + 20, box.y + 20])).toBe(true);
  await request.delete('/api/elements/side');
  await expect(card).toHaveCount(0);
  await add(request, [side]);
  await expect(page.locator('.evidence-badge')).toHaveCount(3);
  await expect(card).toHaveCount(0);
});

test('a plain shape on top hides the evidence under it, and Alt on the toolbar opens nothing', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  await add(request, [{ id: 'top', type: 'rectangle', x: 200, y: 240, width: 160, height: 80, backgroundColor: '#ffffff', fillStyle: 'solid' }, { ...rect, id: 'high', x: 450, y: 10 }]);
  await page.waitForTimeout(800);
  await altClick(page, 230, 320);
  expect(await opened(page)).toEqual([]);
  await page.mouse.click(800, 650); // closes the panel that selecting opened over the box
  await altClick(page, 180, 260);
  expect(await opened(page), 'where the box with evidence shows').toEqual([URL_OF_RECT]);
  const toolbar = await page.locator('.App-toolbar').boundingBox();
  await altClick(page, toolbar.x + toolbar.width / 2, toolbar.y + toolbar.height / 2);
  expect(await opened(page)).toHaveLength(1);
});

test('the toolbar is over a badge, a frame clips it, and a turned shape keeps it on its corner', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  await add(request, [
    { ...rect, id: 'high', x: 450, y: -52 },
    { id: 'f', type: 'frame', name: 'F', x: 800, y: 200, width: 200, height: 200 },
    { ...rect, id: 'out', x: 950, y: 250, width: 160, frameId: 'f' },
    { ...rect, id: 'turned', x: 500, y: 420, width: 200, height: 40, angle: Math.PI / 2 }
  ]);
  await expect(page.locator('.evidence-badge')).toHaveCount(4);
  const turned = await page.locator('.evidence-badge').last().boundingBox();
  expect(turned.x + turned.width / 2, 'the corner of the turned box is on its left').toBeLessThan(600);
  const high = page.locator('.evidence-badge').nth(2);
  const at = await high.boundingBox();
  const covered = await page.evaluate(([x, y]) => !document.elementFromPoint(x, y)?.closest('.evidence-badge'), [at.x + at.width / 2, at.y + at.height / 2]);
  expect(covered, 'the editor\'s own controls stay on top').toBe(true);
});

test('a badge follows evidence that changes, and odd file names neither blank the page nor lose a plain path', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  await request.put('/api/elements/a', { data: { customData: { evidence: { ...evidence, file: './src//other.ts' } } } });
  await page.getByRole('button', { name: 'Evidence: cited · ./src//other.ts:5-7' }).click();
  const source = page.getByRole('dialog', { name: 'Evidence' }).getByRole('link', { name: 'Open source' });
  await expect(source).toHaveAttribute('href', 'https://example.test/blob/a1b2c3d4/src/other.ts#L5-L7');
  await request.put('/api/elements/a', { data: { customData: { evidence: { ...evidence, file: 'a\ud800b.ts' } } } });
  await expect(source).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeVisible();
});

test('a table and a sequence participant, which are groups, have a link card and open on Alt and a click', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  const lane = ['p:lane'];
  await add(request, [
    { id: 't', type: 'rectangle', x: 100, y: 200, width: 200, height: 90, groupIds: ['tg'], customData: { evidence } },
    { id: 'th', type: 'rectangle', x: 100, y: 200, width: 200, height: 40, groupIds: ['tg'], backgroundColor: '#a5d8ff', fillStyle: 'solid' },
    { id: 'p', type: 'rectangle', x: 500, y: 200, width: 160, height: 50, groupIds: lane, backgroundColor: '#a5d8ff', fillStyle: 'solid', customData: { evidence } },
    { id: 'pl', type: 'rectangle', x: 575, y: 250, width: 10, height: 200, groupIds: lane }
  ]);
  await page.route('**/api/evidence', route => route.fulfill({ json: { urlTemplate: TEMPLATE } }));
  await page.addInitScript(() => { window.opened = []; window.open = (...args) => { window.opened.push(args); return null; }; });
  await page.goto('/');
  await page.waitForTimeout(1500);
  for (const x of [180, 530]) {
    await page.mouse.click(x, 270);
    const actions = page.getByRole('group', { name: 'Element actions' });
    await expect(actions.getByRole('button', { name: 'Copy link to this' })).toBeVisible();
    await expect(actions.getByRole('textbox', { name: 'Subtext' }), 'nothing is added to part of a group').toHaveCount(0);
    await page.mouse.click(900, 650);
    await altClick(page, x, 270);
  }
  expect(await opened(page)).toEqual([URL_OF_RECT, URL_OF_RECT]);
});

test('tabbing to a badge off the screen leaves every badge where its element is', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  await add(request, [{ ...rect, id: 'far', x: 4000 }]);
  await expect(page.locator('.evidence-badge')).toHaveCount(3);
  const first = page.locator('.evidence-badge').first();
  const before = await first.boundingBox();
  await page.locator('.evidence-badge').last().focus();
  expect((await first.boundingBox()).x).toBe(before.x);
});

test('Alt and a click on an arrow or its curve opens its source, and not away from it', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  const lines = { grade: 'cited', file: 'a.ts', lines: [1, 1], commit: 'a1b2c3d4', quote: 'x' };
  await add(request, [{ id: 'curve', type: 'arrow', x: 400, y: 500, width: 200, height: 160, points: [[0, 0], [100, 160], [200, 0]], roundness: { type: 2 }, customData: { evidence: lines } }]);
  await request.put('/api/elements/ar', { data: { customData: { evidence: lines } } });
  await page.waitForTimeout(800);
  const url = 'https://example.test/blob/a1b2c3d4/a.ts#L1-L1';
  await altClick(page, 450, 355); // the page is 52px below the top of the window
  expect(await opened(page), 'just off a straight arrow').toEqual([url]);
  await altClick(page, 450, 382);
  expect(await opened(page), 'well off it').toHaveLength(1);
  // Where the rounded curve runs, away from the straight segment between its points.
  await altClick(page, 472, 691);
  expect(await opened(page)).toHaveLength(2);
});

test('Alt and a click on lines: hidden, turned, filled and close ones', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  const of = file => ({ customData: { evidence: { grade: 'cited', file, lines: [1, 1], commit: 'a1b2c3d4', quote: 'x' } } });
  const across = (id, x, y) => ({ id, type: 'arrow', x, y, width: 200, height: 0, points: [[0, 0], [200, 0]] });
  const square = { type: 'line', width: 100, height: 100, points: [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]], backgroundColor: '#99e9f2', fillStyle: 'solid' };
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await add(request, [
    // An arrow passing under a database: its body is a filled line, its evidence on a see-through box over it.
    { ...across('under', 650, 150), ...of('under.ts') },
    { ...square, id: 'body', x: 700, y: 100 },
    { id: 'db', type: 'rectangle', x: 700, y: 100, width: 100, height: 100, ...of('db.ts') },
    { ...square, id: 'polygon', x: 900, y: 100, ...of('polygon.ts') },
    // Turned a quarter, it is drawn down the page from (1000, 300) to (1000, 500).
    { ...across('turned', 900, 400), angle: Math.PI / 2, ...of('turned.ts') },
    { ...across('near', 400, 550), ...of('near.ts') },
    { ...across('higher', 400, 560), ...of('higher.ts') }
  ]);
  await page.waitForTimeout(800);
  const files = async () => (await opened(page)).map(url => url.match(/a1b2c3d4\/(.*)#/)[1]);
  // The page is 52px below the top of the window.
  await altClick(page, 725, 202);
  await altClick(page, 950, 202);
  await altClick(page, 1000, 382);
  await altClick(page, 920, 452); // where it would be if it were not turned
  await altClick(page, 450, 603);
  expect(await files()).toEqual(['db.ts', 'polygon.ts', 'turned.ts', 'near.ts']);
});

test('Alt and a click on polygons, a cloud, a turned curve and unpainted backgrounds', async ({ page, request }) => {
  await open(page, request, TEMPLATE);
  const of = file => ({ customData: { evidence: { grade: 'parsed', file, lines: [1, 1], commit: 'a1b2c3d4' } } });
  const across = (id, x, y, width) => ({ id, type: 'arrow', x, y, width, height: 0, points: [[0, 0], [width, 0]], ...of(id) });
  const fill = { backgroundColor: '#99e9f2', fillStyle: 'solid' };
  const cloud = shapeElements({ id: 'cloud', nodeId: 'cloud', kind: 'cloud', x: 900, y: 150, width: 200, height: 120, label: '', fill: '#99e9f2', stroke: '#1e1e1e', fontSize: 16 });
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await add(request, [
    // Drawn from its apex, so half of it is left of its x.
    { id: 'tri', type: 'line', x: 600, y: 150, width: 200, height: 200, points: [[0, 0], [100, 200], [-100, 200], [0, 0]], ...fill, ...of('tri') },
    across('under', 920, 210, 160),
    across('below', 920, 320, 150),
    ...cloud.map(e => (e.id === 'cloud' ? { ...e, ...of('cloud') } : e)),
    { id: 'curve', type: 'arrow', x: 400, y: 450, width: 480, height: 200, points: [[0, 0], [160, 200], [320, 200], [480, 0]], roundness: { type: 2 }, angle: Math.PI / 2, ...of('curve') },
    across('noted', 100, 550, 250),
    { id: 'note', type: 'text', x: 150, y: 540, width: 60, height: 25, text: 'note', fontSize: 20, backgroundColor: '#99e9f2' },
    { id: 'scribble', type: 'freedraw', x: 250, y: 530, width: 60, height: 40, points: [[0, 0], [30, 0], [60, 40]], pressures: [], simulatePressure: true, backgroundColor: '#99e9f2' }
  ]);
  await page.waitForTimeout(800);
  // The page is 52px below the top of the window.
  for (const [x, y] of [[560, 320], [960, 210], [1040, 320], [527, 562], [180, 550], [260, 550]]) {
    await altClick(page, x, y + 52);
    await page.mouse.click(1150, 800);
  }
  expect((await opened(page)).map(url => url.match(/a1b2c3d4\/(.*)#/)[1])).toEqual(['tri', 'cloud', 'below', 'curve', 'noted', 'noted']);
});
