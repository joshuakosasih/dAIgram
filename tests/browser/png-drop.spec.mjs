import { test, expect } from '@playwright/test';
import { base } from './fixtures.mjs';

// The reader here is Excalidraw's own, so this also shows that excalidraw.com can read the pictures daigram writes.
test('a picture that carries its scene opens when dropped on the editor, and is saved', async ({ page, request }) => {
  await request.post('/api/elements/sync', { data: { elements: [{ ...base, id: 'dropped-box', type: 'rectangle', index: 'a0' }] } });
  const picture = await (await request.post('/api/export/image', { data: { format: 'png', embedScene: true, renderer: 'node' } })).json();
  await request.delete('/api/elements/clear');
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();

  // No click first: a file dragged in from outside is the only thing that happens on the page.
  await page.locator('.excalidraw').first().evaluate((target, data) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], 'a.excalidraw.png', { type: 'image/png' }));
    for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: 600, clientY: 400 }));
  }, picture.data);

  await expect.poll(async () => (await (await request.get('/api/elements')).json()).elements.map((e) => [e.id, e.type])).toEqual([['dropped-box', 'rectangle']]);
});
