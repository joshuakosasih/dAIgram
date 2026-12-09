import { test, expect } from '@playwright/test';
import { paintedBox } from './canvas-pixels.mjs';
import { layoutSequence } from '../../dist/core/sequence-layout.js';
import { prepareElement } from '../../dist/core/normalize.js';

const GREEN = [47, 158, 68]; // #2f9e44, the stroke of the API participant

async function drawSequence(request, spec) {
  const { elements } = layoutSequence(spec);
  const res = await request.post('/api/elements/batch', { data: { elements: elements.map(prepareElement) } });
  expect(res.ok()).toBeTruthy();
}

test('messages stay level and attached to their ports when a participant is dragged', async ({ page, request }) => {
  await request.delete('/api/elements/clear');
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await drawSequence(request, {
    nodes: [{ id: 'client', label: 'Client' }, { id: 'api', label: 'API', color: 'green' }],
    edges: [{ from: 'client', to: 'api', label: 'request' }, { from: 'api', to: 'client', label: 'reply', style: 'dashed' }]
  });
  await expect.poll(() => paintedBox(page, GREEN)).not.toBeNull();
  const lane = await paintedBox(page, GREEN);
  const at = { x: (lane.left + lane.right) / 2, y: lane.bottom - 12 };
  const lifelineX = async () => (await (await request.get('/api/elements')).json()).elements.find(e => e.id === 'api-lifeline').x;
  const before = await lifelineX();

  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 60, at.y, { steps: 6 });
  await page.mouse.move(at.x + 120, at.y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(lifelineX).toBeGreaterThan(before + 60);

  await expect.poll(async () => {
    const all = (await (await request.get('/api/elements')).json()).elements;
    const byId = new Map(all.map(e => [e.id, e]));
    return all.filter(e => e.type === 'arrow').every(arrow => arrow.points.every(p => Math.abs(p[1]) < 0.5) && [[arrow.startBinding, arrow.x], [arrow.endBinding, arrow.x + arrow.points.at(-1)[0]]].every(([binding, tip]) => {
      const port = byId.get(binding.elementId);
      return tip >= port.x - 6 && tip <= port.x + port.width + 6 && Math.abs(port.y + port.height / 2 - arrow.y) < 1;
    }));
  }).toBe(true);
});
