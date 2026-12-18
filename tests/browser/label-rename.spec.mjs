import { test, expect } from '@playwright/test';

test('a label renamed through the API is measured by the browser and saved back with a size', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [] } });
  await request.post('/api/elements/sync', { data: { elements: [
    { id: 'dia', type: 'diamond', x: 400, y: 200, width: 200, height: 120, boundElements: [{ type: 'text', id: 'dia-label' }] },
    { id: 'dia-label', type: 'text', x: 450, y: 240, width: 60, height: 25, text: 'Go on', originalText: 'Go on', fontSize: 20, containerId: 'dia' }
  ] } });
  await request.put('/api/elements/dia-label', { data: { text: 'Is it a valid request' } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Sync to Backend', exact: true }).click();
  await page.waitForTimeout(700);
  const label = (await (await request.get('/api/elements')).json()).elements.find(e => e.id === 'dia-label');
  expect(label.text).toContain('valid');
  expect(label.width, 'measured').toBeGreaterThan(20);
  expect(label.containerId).toBe('dia');
});
