import type { Page } from '@playwright/test';

export async function openPhoneSearch(page: Page): Promise<void> {
  const trigger = page.locator('.search-trigger');
  if ((page.viewportSize()?.width ?? Infinity) > 640) return;
  await trigger.waitFor();
  if (!(await page.locator('#atlas-place-search').isVisible())) {
    await trigger.click();
  }
}

export async function openHeaderOptions(page: Page): Promise<void> {
  const trigger = page.locator('.utilities-trigger');
  if ((page.viewportSize()?.width ?? Infinity) > 640) return;
  await trigger.waitFor();
  if (!(await page.locator('#atlas-header-utilities').isVisible())) {
    await trigger.click();
  }
}

export async function setHeaderLanguage(page: Page, language: 'de' | 'en'): Promise<void> {
  await openHeaderOptions(page);
  await page
    .getByRole('button', { name: language === 'de' ? 'DE · Deutsch' : 'EN · English' })
    .click();
  if (await page.locator('.utilities-trigger').isVisible()) await page.keyboard.press('Escape');
}
