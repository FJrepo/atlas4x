import { expect, test } from '@playwright/test';

const publicSite = process.env['ATLAS_E2E_PUBLIC'] === '1';

for (const [width, height] of [
  [360, 740],
  [390, 844],
  [1440, 900],
]) {
  for (const [language, title] of [
    ['de', 'Impressum & Datenschutz'],
    ['en', 'Imprint & privacy'],
  ]) {
    test(`footer opens the ${language} legal page at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const release = publicSite ? 'at-public' : 'mock-0.1-public';
      // A wide scale bar gives the attribution links less room to wrap.
      const view = publicSite ? '4785000,2806000,34.9' : '4312000,2680000,34.9';
      await page.goto(
        `/?release=${release}&lang=${language}${width <= 640 ? `&view=${view}` : ''}`,
      );

      const link = page.locator('footer.bottom-bar').getByRole('link', { name: title });
      await expect(link).toBeInViewport({ ratio: 1 });
      const clippedWords = await link.locator('span').evaluate(async (label) => {
        await document.fonts.ready;
        const text = label.firstChild!;
        const bounds = label.closest('a')!.getBoundingClientRect();
        const dock = label.closest('footer')!.getBoundingClientRect();
        const range = document.createRange();
        return [...text.textContent!.matchAll(/\S+/g)].flatMap((word) => {
          range.setStart(text, word.index);
          range.setEnd(text, word.index + word[0].length);
          const rects = range.getClientRects();
          return rects.length === 1 &&
            rects[0].left >= bounds.left - 1 &&
            rects[0].right <= bounds.right + 1 &&
            rects[0].top >= dock.top - 1 &&
            rects[0].bottom <= Math.min(dock.bottom, innerHeight) + 1
            ? []
            : [word[0]];
        });
      });
      expect(clippedWords).toEqual([]);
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
