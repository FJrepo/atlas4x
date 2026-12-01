import { expect, test } from '@playwright/test';

test('the masthead renders Wabengipfel beside the live title', async ({ page }) => {
  await page.goto('/?release=mock-0.1');

  const brand = page.locator('.masthead .brand');
  const mark = brand.locator('.brand-mark');
  const svg = mark.locator('svg');
  await expect(mark).toHaveAttribute('aria-hidden', 'true');
  await expect(svg).toBeVisible();
  await expect(svg).toHaveCSS('width', '32px');
  await expect(svg).toHaveCSS('height', '32px');
  await expect(svg.locator('polygon')).toHaveCount(6);
  await expect(brand.locator('.wordmark')).toHaveText('Atlas4X');
  await expect(brand.getByRole('heading', { level: 1 })).toBeVisible();
});
