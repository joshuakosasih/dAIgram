import { test, expect } from '@playwright/test';

test('the line tool is last in the toolbar, after the eraser', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sync to Backend', exact: true })).toBeEnabled();
  const line = page.locator('.ToolIcon:has([data-testid="toolbar-line"])');
  const eraser = page.locator('.ToolIcon:has([data-testid="toolbar-eraser"])');
  await expect(line).toBeVisible();
  expect((await line.boundingBox()).x).toBeGreaterThan((await eraser.boundingBox()).x);
});
