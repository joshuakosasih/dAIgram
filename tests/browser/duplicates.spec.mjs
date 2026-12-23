import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';

const frame = (id, name, x, index) => ({ ...base, id, type: 'frame', name, x, y: 0, width: 800, height: 500, index });
const box = (id, x, frameId, index, link) => ({ ...base, id, type: 'rectangle', x, y: 150, width: 300, height: 200, backgroundColor: '#a5d8ff', frameId, index, link });
const scene = () => [
  frame('fa', 'Alpha', 0, 'a0'), box('go', 200, 'fa', 'a1', '?element=fb'),
  frame('fb', 'Beta', 1200, 'a2'), box('home', 1400, 'fb', 'a3', '?element=fa')
];

async function open(page, request, elements = scene()) {
  expect((await request.post('/api/elements/sync', { data: { elements } })).ok()).toBeTruthy();
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save now', exact: true })).toBeEnabled();
}

const saved = async (request) => (await (await request.get('/api/elements')).json()).elements;
const press = async (page, key) => { await page.keyboard.press(key); await page.waitForTimeout(200); };

// The copies by what they are: the two frames and the linked box on each.
async function copies(request, count) {
  await expect.poll(async () => (await saved(request)).length).toBe(count);
  const all = await saved(request);
  const fresh = all.filter(e => !['fa', 'go', 'fb', 'home'].includes(e.id));
  const named = name => fresh.find(e => e.name === name);
  const on = f => fresh.find(e => e.frameId === f.id);
  return { all, fresh, named, on };
}

for (const [how, keys] of [['copy and paste', ['Control+c', 'Control+v']], ['duplicate', ['Control+d']]]) {
  test(`${how} of linked frames links the copies to each other`, async ({ page, request }) => {
    await open(page, request);
    await page.mouse.click(640, 800);
    await press(page, 'Control+a');
    for (const key of keys) await press(page, key);
    const { all, named, on } = await copies(request, 8);
    const [alpha, beta] = [named('Alpha 2'), named('Beta 2')];
    expect(alpha && beta).toBeTruthy();
    expect(on(alpha).link).toBe(`?element=${beta.id}`);
    expect(on(beta).link).toBe(`?element=${alpha.id}`);
    expect(all.find(e => e.id === 'go').link).toBe('?element=fb');
    expect(all.find(e => e.id === 'home').link).toBe('?element=fa');
  });
}

test('an element cut and pasted keeps the link that leads to it', async ({ page, request }) => {
  await open(page, request, [box('go', 50, null, 'a0', '?element=target'), { ...box('target', 500, null, 'a1', null), backgroundColor: '#ffc9c9' }]);
  const canvas = await page.locator('canvas.interactive').boundingBox();
  await page.mouse.click(canvas.x + 650, canvas.y + 250); // the second box
  await press(page, 'Control+x');
  await expect.poll(async () => (await saved(request)).length).toBe(1);
  await page.mouse.click(canvas.x + 600, canvas.y + 600);
  await press(page, 'Control+v');
  await expect.poll(async () => (await saved(request)).length).toBe(2);
  const [go, pasted] = ['go', null].map(id => saved(request).then(all => all.find(e => id ? e.id === id : e.id !== 'go')));
  expect((await go).link).toBe(`?element=${(await pasted).id}`);
});
