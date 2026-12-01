import { expect, test } from '@playwright/test';
import type {} from '../src/app/app';
import { chooseLens, legendDisclosure } from './legend';

test('the desktop strip exposes classes and keeps the signs sheet out of the fit', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?release=mock-0.1&lang=en&lens=terrain');
  await expect.poll(() => page.evaluate(() => window.__atlas?.labelIdle)).toBe(true);
  const strip = page.getByRole('region', { name: 'Map legend' });
  const toggle = legendDisclosure(page);
  const trigger = strip.getByRole('button', { name: /^Map signs \d+$/u });
  const sheet = page.locator('#legend-signs');
  await expect(strip.getByRole('button')).toHaveCount(1);
  const baseline = await strip.boundingBox();
  expect(baseline?.height).toBe(79);
  const thumbnails = strip.locator('.terrain-thumbnails .terrain-swatch');
  await expect(thumbnails).toHaveCount(7);
  const coverage = strip.locator('.fog-key');
  await expect(coverage.getByText('Neighbouring area')).toBeVisible();
  await expect(coverage.getByText('Outside data coverage')).toBeVisible();
  const sprite = await thumbnails.evaluateAll((tiles) =>
    tiles.map((tile) => getComputedStyle(tile, '::before').backgroundImage),
  );
  expect(sprite.every((image) => image.includes('/terrain-legend.png'))).toBe(true);
  const asset = await page.request.get('/assets/terrain-art/terrain-legend.png');
  expect(asset.ok()).toBe(true);
  expect((await asset.body()).length).toBeLessThanOrEqual(30_000);
  await expect(sheet.locator('app-map-legend-signs')).toHaveCount(0);
  const view = () => page.evaluate(() => window.__atlas?.view);
  const fitted = await view();

  await trigger.press('Space');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(sheet.locator('app-map-legend-signs')).toBeVisible();
  const popover = (await sheet.boundingBox())!;
  const water = (await strip.getByText('Water', { exact: true }).boundingBox())!;
  expect(popover.y + popover.height).toBeLessThanOrEqual(baseline!.y);
  expect(popover.y + popover.height).toBeLessThan(water.y);
  expect(await view()).toEqual(fitted);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');

  await trigger.press('Enter');
  await expect(sheet).toBeVisible();
  await page.locator('.masthead').click({ position: { x: 1, y: 1 } });
  await expect(sheet).toBeHidden();
  expect(await strip.boundingBox()).toEqual(baseline);
  await trigger.press('Enter');
  await toggle.click();
  await expect(strip).toBeHidden();
  await expect(sheet).toBeHidden();
  await toggle.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');

  await page.getByRole('button', { name: 'Population', exact: true }).click();
  await expect(strip.getByRole('heading', { name: 'Population' })).toBeVisible();
  await expect(strip.locator('.legend-unit')).toHaveText('people per tile');
  await expect(strip.locator('.ramp')).toHaveCSS('background-image', 'none');
  await expect(strip.getByText('less', { exact: true })).toBeVisible();
  await expect(strip.getByText('more', { exact: true })).toBeVisible();
  expect((await strip.boundingBox())?.height).toBe(baseline?.height);
  const marks = await strip.locator('.ramp-marks span').allTextContents();
  expect(marks.length).toBeGreaterThan(1);
  expect(new Set(marks).size).toBe(marks.length);
  await expect(strip.locator('.ramp li').first()).toHaveText(/^below .+ people per tile$/u);
});

test(
  'the phone legend opens a wide scrollable sheet and Escape restores the trigger',
  { tag: '@smoke' },
  async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?release=mock-0.1&lens=terrain&lang=de');
    const trigger = page.getByRole('button', { name: 'Legende: Gelände' });
    const sheet = page.locator('.legend-sheet');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger.locator('.legend-mini')).toHaveAttribute('aria-hidden', 'true');
    expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await trigger.press('Enter');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('heading', { name: 'Gelände' })).toBeVisible();
    const box = (await sheet.boundingBox())!;
    expect(box.x).toBe(7);
    expect(box.width).toBe(376);
    expect(box.height).toBeLessThanOrEqual(844 * 0.4);
    await expect(sheet.locator('.legend-handle')).toBeVisible();
    const close = sheet.getByRole('button', { name: 'Legende ausblenden' });
    await close.click();
    await expect(sheet).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.press('Enter');
    expect(box.y + box.height).toBeLessThan((await trigger.boundingBox())!.y);
    await sheet.locator('.legend-notes summary').press('Enter');
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(trigger).toBeFocused();
  },
);

for (const width of [390, 1440]) {
  test(
    `shows the grouped lens in the dock with the legend closed at ${width}px`,
    { tag: width === 390 ? '@smoke' : [] },
    async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/?release=mock-0.1&lang=en&lens=terrain');
      const legend = legendDisclosure(page);
      await expect(legend).toBeVisible();
      if ((await legend.getAttribute('aria-expanded')) === 'true') await legend.click();
      const label = 'Built-up per capita';
      await chooseLens(page, label);
      const trigger = page.locator('.lens-menu-trigger');
      await expect(trigger.locator('span:visible').first()).toHaveText(label);
      await expect(legend).toHaveAttribute('aria-expanded', 'false');
    },
  );
}
