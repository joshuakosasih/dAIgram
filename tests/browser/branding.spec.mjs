import { test, expect } from '@playwright/test';

test('the tab and the header say daigram', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('daigram');
  await expect(page.getByRole('heading', { level: 1, name: 'daigram' })).toBeVisible();
});
