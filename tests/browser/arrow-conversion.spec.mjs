import { test, expect } from '@playwright/test';

const A = { id: 'a', type: 'rectangle', x: 100, y: 200, width: 160, height: 80, text: 'A' };
const B = { id: 'b', type: 'rectangle', x: 500, y: 300, width: 160, height: 80, text: 'B' };

const scene = async request => (await (await request.get('/api/elements')).json()).elements.filter(e => !e.isDeleted);
const end = arrow => { const p = arrow.points; return [[arrow.x + p[0][0], arrow.y + p[0][1]], [arrow.x + p.at(-1)[0], arrow.y + p.at(-1)[1]]]; };
// How far a point is from the outline of a box, from inside as well as from outside: a point at the centre is far from it.
const outline = (point, b) => {
  const inside = point[0] >= b.x && point[0] <= b.x + b.width && point[1] >= b.y && point[1] <= b.y + b.height;
  if (inside) return Math.min(point[0] - b.x, b.x + b.width - point[0], point[1] - b.y, b.y + b.height - point[1]);
  return Math.hypot(Math.max(b.x - point[0], 0, point[0] - (b.x + b.width)), Math.max(b.y - point[1], 0, point[1] - (b.y + b.height)));
};
const sync = async page => { await page.getByRole('button', { name: 'Sync to Backend', exact: true }).click(); await page.waitForTimeout(700); };

async function open(page, request, arrow) {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/batch', { data: { elements: [A, B, arrow] } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  await sync(page);
}

async function expectOnOutlines(page, request, label) {
  await sync(page);
  const els = await scene(request);
  const [arrow, a, b] = ['ar', 'a', 'b'].map(id => els.find(e => e.id === id));
  const [from, to] = end(arrow);
  expect(outline(from, a), `${label}: the start is on the outline of A`).toBeLessThan(14);
  expect(outline(to, b), `${label}: the end is on the outline of B`).toBeLessThan(14);
  expect([arrow.startBinding?.elementId, arrow.endBinding?.elementId], `${label}: still bound`).toEqual(['a', 'b']);
  expect((a.boundElements ?? []).some(r => r.id === 'ar') && (b.boundElements ?? []).some(r => r.id === 'ar'), `${label}: both shapes list the arrow`).toBe(true);
}

for (const [kind, title] of [['curved', 'Curved arrow'], ['sharp', 'Sharp arrow']]) {
  test(`an elbow arrow changed to a ${kind} one stays on the outlines of its shapes when a shape is moved`, async ({ page, request }) => {
    await open(page, request, { id: 'ar', type: 'arrow', x: 0, y: 0, start: { id: 'a' }, end: { id: 'b' }, elbowed: true });
    await page.mouse.click(298, 342); // the vertical stretch of the elbow
    await page.getByTitle(title).click();
    await page.waitForTimeout(400);
    await expectOnOutlines(page, request, 'after the change');
    await page.mouse.click(1000, 700);
    await page.mouse.move(580, 352); await page.mouse.down(); await page.mouse.move(600, 392, { steps: 6 }); await page.mouse.up(); // B
    await page.waitForTimeout(400);
    await sync(page);
    expect((await scene(request)).find(e => e.id === 'b').y, 'B moved').toBeGreaterThan(330);
    await expectOnOutlines(page, request, 'after moving B');
    await page.mouse.click(1000, 700);
    await page.mouse.move(180, 252); await page.mouse.down(); await page.mouse.move(150, 222, { steps: 6 }); await page.mouse.up(); // A
    await page.waitForTimeout(400);
    await sync(page);
    expect((await scene(request)).find(e => e.id === 'a').x, 'A moved').toBeLessThan(100);
    await expectOnOutlines(page, request, 'after moving A');
  });
}

test('a curved arrow made through the API is the control: it stays on the outlines when a shape is moved', async ({ page, request }) => {
  await open(page, request, { id: 'ar', type: 'arrow', x: 0, y: 0, start: { id: 'a' }, end: { id: 'b' } });
  await page.mouse.move(580, 352); await page.mouse.down(); await page.mouse.move(600, 392, { steps: 6 }); await page.mouse.up();
  await page.waitForTimeout(400);
  await sync(page);
  expect((await scene(request)).find(e => e.id === 'b').y).toBeGreaterThan(330);
  await expectOnOutlines(page, request, 'the control');
});
