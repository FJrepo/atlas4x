import { chooseLens, openLegendSigns } from './legend';
import { existsSync, readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type {} from '../src/app/app';

const releaseDirectory = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releaseDirectory);
const at: string | undefined = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).at
  : undefined;
const haveAustria = at && existsSync(new URL(`${at}/manifest.json`, releaseDirectory));
const austrianRelease = '/?release=at';
const graz = '&city=AT%3Agem%3A2026%3A60101';

async function ready(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
}

async function expectTarget(target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  const { width, height } = (await target.boundingBox())!;
  expect(width).toBeGreaterThanOrEqual(24);
  expect(height).toBeGreaterThanOrEqual(24);
}

test(
  'stores the chosen language and gives a valid link language precedence for that visit',
  { tag: '@smoke' },
  async ({ page }) => {
    const url = '/?release=mock-0.1';
    await page.goto(url);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await page.getByRole('button', { name: /Deutsch/ }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await page.goto(url + '&lang=invalid');
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await page.goto(url + '&lang=en');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await page.goto(url);
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await page.goto(url + '&lang=en');
    await page.getByRole('button', { name: /Deutsch/ }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    expect(new URL(page.url()).searchParams.get('lang')).toBe('de');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  },
);

test('keeps the chosen language when revisiting views with Back and Forward', async ({ page }) => {
  await ready(page, '/?release=mock-0.1&lens=terrain&lang=en');
  await chooseLens(page, 'Population');
  await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('population');
  await page.getByRole('button', { name: /Deutsch/ }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');

  await page.goBack();
  await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('terrain');
  await expect(page.getByRole('button', { name: 'Bevölkerung', exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('lang')).toBe('de');
  await page.goForward();
  await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('population');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  expect(new URL(page.url()).searchParams.get('lang')).toBe('de');
});

test('map notes expose the metric method through a keyboard disclosure', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await ready(page, '/?release=mock-0.1&lens=population');
  const notes = (await openLegendSigns(page)).locator('.legend-notes');
  await expect(notes).toBeVisible();
  await expect(notes.locator('.legend-note').filter({ hasText: 'Method ·' })).toBeHidden();
  await notes.locator('summary').press('Enter');
  await expect(notes.locator('.legend-note').filter({ hasText: 'Method ·' })).toBeVisible();
  await expect(page.locator('#map-legend .legend-metric')).not.toHaveAttribute('title');
});

test('minimally sized targets and map notes work at touch widths', async ({ browser }) => {
  test.skip(!haveAustria, 'Uses the real Austria edition for the relief light and profile sources');
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  try {
    const page = await context.newPage();
    await ready(page, '/');
    await expectTarget(page.locator('app-tour-guide .primary'));
    await expectTarget(page.locator('app-tour-guide .exit'));
    await ready(page, austrianRelease + '&relief=1');
    await expect(page.locator('app-tour-guide')).toHaveCount(0);
    for (const button of await page.locator('.masthead button:visible').all()) {
      await expectTarget(button);
    }
    await page.locator('.layers-trigger').tap();
    await expectTarget(page.locator('#mobile-layers .relief-light-trigger'));
    await page.keyboard.press('Escape');
    const legend = page.locator('#map-legend');
    const notes = legend.locator('.legend-notes');
    if (!(await notes.isVisible())) await legend.locator('button.legend-heading').tap();
    await notes.locator('summary').tap();
    await expect(notes.locator('.legend-note').filter({ hasText: 'Method ·' })).toBeVisible();
    await ready(page, austrianRelease + graz + '&cityTab=work');
    const profile = page.locator('app-city-panel');
    await expectTarget(profile.locator('.source-link:visible').first());
    const occupation = profile.locator('[data-topic="sector"]');
    if (await occupation.count()) {
      await expect(occupation).not.toHaveAttribute('open', '');
      await occupation.locator('summary').tap();
      await expectTarget(occupation.locator('.source-link'));
    }
    await page.locator('#city-tab-sources').tap();
    const observations = page.locator('.observations');
    const method = observations.locator('.observation-method').first();
    await expect(method).toBeHidden();
    await observations.locator('summary').tap();
    await expect(method).toBeVisible();
    await expect(method).toContainText('Method ·');
  } finally {
    await context.close();
  }
});

test('Cities virtualizes large results and preserves sequential keyboard access and list positions', async ({
  page,
}) => {
  test.skip(!haveAustria, 'Uses the full Austria municipality catalogue');
  await ready(page, austrianRelease);
  await page.getByRole('button', { name: 'Cities', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Cities', exact: true });
  const search = dialog.getByRole('searchbox');
  await expect(search).toBeFocused();
  await dialog.getByRole('combobox').selectOption('all');
  const viewport = dialog.locator('.virtual-cities');
  const rows = viewport.getByRole('listitem');
  await expect(rows.first()).toHaveAttribute('aria-posinset', '1');
  const total = Number(await rows.first().getAttribute('aria-setsize'));
  expect(total).toBeGreaterThan(1000);
  expect(await rows.count()).toBeLessThan(100);
  const lastRendered = rows.last();
  const index = Number(await lastRendered.getAttribute('data-city-index'));
  // Begin the tab exactly at the rendered boundary without scrolling first.
  await lastRendered.locator('.row-pin').evaluate((el) =>
    (el as HTMLElement).focus({
      preventScroll: true,
    }),
  );
  await page.keyboard.press('Tab');
  const next = viewport.locator(`[data-city-index="${index + 1}"] .city-row`);
  await expect(next).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(viewport.locator(`[data-city-index="${index}"] .row-pin`)).toBeFocused();
  await dialog.getByRole('button', { name: 'Close Cities' }).press('Shift+Tab');
  await expect(rows.last()).toHaveAttribute('aria-posinset', String(total));
  await expect(rows.last().locator('.row-pin')).toBeFocused();
  expect(await rows.count()).toBeLessThan(100);

  await search.fill('Mauterndorf');
  await expect(viewport).toHaveCount(0);
  await expect(dialog.getByRole('listitem')).toHaveCount(1);
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: /^Mauterndorf\b/ })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Show on map · Mauterndorf' })).toBeFocused();
});

for (const { language, theme, width, height } of [
  { language: 'de', theme: 'dark', width: 1440, height: 900 },
  { language: 'en', theme: 'light', width: 1440, height: 900 },
  { language: 'de', theme: 'light', width: 390, height: 844 },
  { language: 'en', theme: 'dark', width: 390, height: 844 },
] as const) {
  test(`centres topic chips and presents modelled units and row pins at ${width}px, ${language}, ${theme}`, async ({
    page,
  }) => {
    test.skip(!haveAustria, 'Uses the Austria Explorer catalogue and municipality names');
    await page.setViewportSize({ width, height });
    await page.addInitScript((theme) => localStorage.setItem('atlas4x.theme', theme), theme);
    await ready(page, austrianRelease + `&lang=${language}&explorer=municipality`);
    const explorer = page.locator('app-explorer-panel');
    const overview = explorer.locator('[data-set=overview]');
    await expect(overview).toHaveAttribute('aria-pressed', 'true');
    await expect(overview.locator('.set-count')).toHaveCount(0);
    await expect(explorer.locator('[data-set=all] .set-count')).toHaveText(/^\d+$/);
    const population = explorer.locator('[data-set=populationSettlement]');
    const chipHeight = (await overview.boundingBox())!.height;
    expect((await population.boundingBox())!.height).toBe(chipHeight);
    const chip = (await overview.boundingBox())!;
    const text = (await overview.locator('span').boundingBox())!;
    expect(Math.abs(chip.y + chip.height / 2 - text.y - text.height / 2)).toBeLessThan(1);
    await population.click();
    expect((await population.boundingBox())!.height).toBe(chipHeight);
    await overview.click();

    const gdp = explorer.getByRole('columnheader', {
      name: language === 'de' ? 'Geschätztes BIP Mio. €' : 'Estimated GDP million EUR',
      exact: true,
    });
    await expect(gdp.locator('.method')).toHaveText('ⓘ');
    const density = explorer
      .getByRole('button', { name: /Method for Pop\. density|Methode für Bev\.-Dichte/ })
      .locator('../..');
    await expect(density.locator('.method')).toHaveText('≈');
    const alignment = await density.locator('.heading-unit').evaluate((unit) => ({
      markerRight: unit.querySelector('button')!.getBoundingClientRect().right,
      unitLeft: unit.querySelector('small')!.getBoundingClientRect().left,
      unitRight: unit.querySelector('small')!.getBoundingClientRect().right,
      headerRight:
        unit.getBoundingClientRect().right - parseFloat(getComputedStyle(unit).paddingInlineEnd),
    }));
    expect(alignment.markerRight).toBeCloseTo(alignment.unitLeft, 0);
    expect(alignment.unitRight).toBeCloseTo(alignment.headerRight, 0);
    await expect(explorer.locator('.table-legend')).toContainText('≈');
    const sort = density.getByRole('button', {
      name: language === 'de' ? /^Bev\.-Dichte / : /^Pop\. density /,
    });
    await sort.click();
    await expect(density).toHaveAttribute('aria-sort', 'ascending');

    const search = explorer.getByRole('searchbox');
    const action = language === 'de' ? 'Auf der Karte zeigen' : 'Show on map';
    const rightEdges: number[] = [];
    for (const name of ['Mauterndorf', 'St. Georgen bei Obernberg am Inn']) {
      await page.mouse.move(0, 0);
      await search.fill(name);
      const cell = explorer.getByRole('gridcell', { name, exact: true });
      const pin = cell.getByRole('button', { name: action + ' · ' + name });
      await expectTarget(pin);
      await expect(pin).not.toHaveAttribute('title');
      await expect(cell.locator('.name')).toHaveCSS('text-overflow', 'ellipsis');
      await expect(pin).toBeVisible();
      await expect(pin).toHaveCSS('opacity', '1');
      const { x, width: size } = (await pin.boundingBox())!;
      rightEdges.push(x + size);
      const nameBounds = (await cell.locator('.name').boundingBox())!;
      expect(nameBounds.x + nameBounds.width).toBeLessThanOrEqual(x);
    }
    expect(rightEdges[0]).toBeCloseTo(rightEdges[1], 0);
    const activePin = explorer.getByRole('button', {
      name: action + ' · St. Georgen bei Obernberg am Inn',
    });
    await activePin.hover();
    await expect(activePin.locator('.pin-tooltip')).toBeVisible();
    await activePin.press('Enter');
    await expect(page.locator('app-tile-inspector')).toContainText(
      'St. Georgen bei Obernberg am Inn',
    );
  });
}

for (const [width, height] of [
  [1230, 740],
  [1280, 800],
  [1440, 900],
  [1920, 1080],
]) {
  test(`map views fit in four balanced columns at ${width} × ${height} in DE and EN`, async ({
    page,
  }) => {
    test.skip(!haveAustria, 'Uses all groups of the Austria map-view menu');
    await page.setViewportSize({ width, height });
    await ready(page, austrianRelease);
    const trigger = page.locator('.lens-menu-trigger');
    const menu = page.locator('#lens-menu');
    for (const language of ['Deutsch', 'English']) {
      await page.getByRole('button', { name: new RegExp(language) }).click();
      await trigger.click();
      await expect(menu).toBeVisible();
      const layout = await menu.evaluate((element) => ({
        scrolling: element.scrollHeight - element.clientHeight,
        columns: new Set(
          Array.from(
            element.querySelectorAll('section'),
            (section) => section.getBoundingClientRect().left,
          ),
        ).size,
      }));
      expect(layout.scrolling).toBeLessThanOrEqual(1);
      expect(layout.columns).toBe(4);
      await expect(menu.getByRole('button').last()).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Escape');
    }
    await page.setViewportSize({ width, height: 320 });
    await trigger.click();
    await expect
      .poll(() => menu.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeGreaterThan(0);
  });
}

test('the scrollable phone map-view menu stops above the dock', async ({ page }) => {
  test.skip(!haveAustria, 'Uses all groups of the Austria map-view menu');
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page, austrianRelease + '&lang=de');
  await page.locator('.lens-menu-trigger').click();
  const menu = page.locator('#lens-menu');
  await expect(menu).toBeVisible();
  const { y, height } = (await menu.boundingBox())!;
  const dock = (await page.locator('.bottom-bar').boundingBox())!;
  expect(y).toBeGreaterThan(0);
  expect(y + height).toBeLessThanOrEqual(dock.y);
  await expect
    .poll(() => menu.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeGreaterThan(0);
});
