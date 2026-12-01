import { expect, test } from '@playwright/test';

const publicSite = process.env['ATLAS_E2E_PUBLIC'] === '1';

for (const width of [390, 1440]) {
  for (const [language, title] of [
    ['de', 'Impressum & Datenschutz'],
    ['en', 'Imprint & privacy'],
  ]) {
    test(`footer opens the ${language} legal page at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const release = publicSite ? 'at-public' : 'mock-0.1';
      await page.goto(`/?release=${release}&lang=${language}`);

      const link = page.locator('footer.bottom-bar').getByRole('link', { name: title });
      await expect(link).toBeInViewport({ ratio: 1 });
      const navigation = page.waitForResponse(
        (response) =>
          response.request().isNavigationRequest() &&
          new URL(response.url()).pathname === '/legal/',
      );
      await link.click();
      const response = await navigation;
      expect(response.status()).toBe(200);
      expect(response.headers()['cache-control']).toBe('no-cache');
      await expect(page).toHaveURL(new RegExp(`/legal/#${language}$`));
      const section = page.locator(`#${language}`);
      await expect(section.getByRole('heading', { name: title, exact: true })).toBeInViewport();
      await expect(section).toHaveAttribute('lang', language);
      expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBe(width);
    });
  }
}

test('both languages and the language navigation work without JavaScript', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    const external: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).origin !== baseURL) external.push(request.url());
    });
    await page.goto('/legal/');
    await expect(page.getByRole('heading', { name: 'Impressum & Datenschutz' })).toBeVisible();
    await page.getByRole('link', { name: 'English' }).click();
    await expect(page).toHaveURL(/\/legal\/#en$/);
    await expect(page.getByRole('heading', { name: 'Imprint & privacy' })).toBeInViewport();
    expect(external).toEqual([]);
  } finally {
    await context.close();
  }
});
