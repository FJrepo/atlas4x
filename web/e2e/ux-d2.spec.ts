import { existsSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { center, hexAt, tileKey, WIDTH } from '../src/app/core/grid/grid';
import type { LakeShape } from '../src/app/core/release/lake-shapes';
import type {} from '../src/app/app';
import { openLayers, legendDisclosure } from './legend';

const graz = 'AT:gem:2026:60101';
const vaduz = 'LI:gem:2026:7001';
const city = (page: Page) => page.getByRole('complementary', { name: 'Gemeindeprofil' });
const inspector = (page: Page) => page.getByRole('complementary', { name: 'Felddetails' });
const search = (page: Page) => page.getByRole('combobox', { name: 'Orte suchen' });
const current = (page: Page) => new URL(page.url()).searchParams;

async function go(page: Page, release: string, params: Record<string, string> = {}) {
  await page.goto('/?' + new URLSearchParams({ release, ...params }));
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
}

test.use({ locale: 'de-AT', reducedMotion: 'reduce' });

test('anchored edition details clear both wrapped mastheads and the legend responds to rotation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1060, height: 900 });
  await go(page, 'mock-0.1');
  const details = page.locator('#vintage-details');
  const masthead = page.locator('.masthead');
  const trigger = page.getByRole('button', { name: 'Datenstand & Ausgabe' });
  const legend = legendDisclosure(page);
  await expect(legend).toHaveAttribute('aria-expanded', 'true');
  await trigger.click();
  for (const viewport of [
    { width: 1060, height: 900 },
    { width: 630, height: 840 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(details).toBeInViewport({ ratio: 1 });
    await expect
      .poll(async () => {
        const [popover, header] = await Promise.all([
          details.boundingBox(),
          masthead.boundingBox(),
        ]);
        return popover!.y >= header!.y + header!.height;
      })
      .toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(legend).toHaveAttribute('aria-expanded', 'false');
  await page.setViewportSize({ width: 1060, height: 900 });
  await expect(legend).toHaveAttribute('aria-expanded', 'true');
});

test.describe('Austria audit edition', () => {
  let edition: string;
  let release: URL;
  test.beforeAll(() => {
    // Older editions show an additional notice that changes the layout.
    const aliases = new URL('../../data/releases/aliases.json', import.meta.url);
    test.skip(!existsSync(aliases), 'Requires installed release aliases');
    edition = JSON.parse(readFileSync(aliases, 'utf8')).at;
    release = new URL(`../../data/releases/${edition}/`, import.meta.url);
    test.skip(
      !existsSync(new URL('manifest.json', release)),
      'Requires the Austria UX audit edition',
    );
  });
  test.use({ viewport: { width: 1440, height: 900 } });

  test('844×390 shows Graz statistics and at least five complete Explorer rows', async ({
    page,
  }) => {
    // Rotate without loading a new page so the responsive logic and the map controls are exercised.
    await page.setViewportSize({ width: 390, height: 844 });
    await go(page, edition, { city: graz, cityTab: 'work' });
    await expect(city(page).getByRole('heading', { name: 'Graz', exact: true })).toBeVisible();
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(city(page).locator('.city-iso-row[open]')).toHaveCount(0);
    const work = city(page).getByRole('region', { name: 'Einwohner und Beschäftigte' });
    await expect(work.locator('.row-value')).toHaveCount(2);
    for (const value of await work.locator('.row-value').all()) {
      await expect(value).toBeInViewport({ ratio: 1 });
    }
    const map = page.getByRole('region', { name: 'Karte', exact: true });
    await expect(map).toBeHidden();
    const switchToMap = page.getByRole('button', { name: 'Karte anzeigen', exact: true });
    await switchToMap.click();
    await expect(city(page)).toBeHidden();
    await expect(map).toBeVisible();
    await expect
      .poll(async () => (await page.locator('.map-space').boundingBox())?.height)
      .toBeGreaterThan(128);
    await page.getByRole('button', { name: 'Gemeindeprofil anzeigen' }).click();
    await expect(work).toBeVisible();

    await page.getByRole('button', { name: 'Explorer', exact: true }).click();
    const explorer = page.getByRole('region', { name: 'Explorer', exact: true });
    await expect(city(page)).toBeHidden();
    await expect
      .poll(() =>
        explorer.locator('cdk-virtual-scroll-viewport').evaluate((viewport) => {
          const clip = viewport.getBoundingClientRect();
          return [...viewport.querySelectorAll('.entry')].filter((row) => {
            const box = row.getBoundingClientRect();
            return box.top >= clip.top && box.bottom <= clip.bottom + 0.5;
          }).length;
        }),
      )
      .toBeGreaterThanOrEqual(5);
    const filter = explorer.getByRole('searchbox');
    await filter.fill('Graz');
    await switchToMap.click();
    await expect(explorer).toBeHidden();
    await expect(map).toBeVisible();
    await page.getByRole('button', { name: 'Explorer anzeigen' }).click();
    await expect(filter).toHaveValue('Graz');

    // Below the portrait width breakpoint, the short-screen switch still replaces the sheet.
    await explorer.getByRole('button', { name: 'Explorer schließen' }).click();
    await page.setViewportSize({ width: 640, height: 360 });
    await expect(city(page)).toBeVisible();
    await switchToMap.click();
    await expect(city(page)).toBeHidden();
    await expect(map).toBeVisible();
  });

  test('Hallstatt’s overnight comparison names the municipalities with both seasons', async ({
    page,
  }) => {
    await go(page, edition);
    await search(page).fill('Hallstatt');
    await page.getByRole('option', { name: /^Hallstatt · Gemeinde/ }).click();
    await city(page).getByRole('tab', { name: 'Kultur & Tourismus' }).click();
    await expect(
      city(page).locator('[data-compare="nightsPerResident"] .compare-national'),
    ).toContainText('Österreich 18,5 · 1.571 Gemeinden mit beiden Saisonen');
  });

  test('Wörthersee on the map and in search opens the same extent with a secondary hex action', async ({
    page,
  }) => {
    const read = <T>(file: string): T => JSON.parse(readFileSync(new URL(file, release), 'utf8'));
    const lakes = read<{ name: string; tile: number; areaKm2: number }[]>(
      'features/lakes.json',
    ).filter(({ name }) => name === 'Wörthersee');
    const markerTile = lakes[0].tile;
    const { q, r } = read<{ q: number[]; r: number[] }>('tiles/index.json');
    const shapePath = 'features/lake-shapes.json';
    const shaped = existsSync(new URL(shapePath, release));
    const point = shaped
      ? read<LakeShape[]>(shapePath).find(({ name }) => name === 'Wörthersee')!.label
      : center(q[markerTile], r[markerTile]);
    await go(page, edition, { view: [...point, 42].join(','), wonders: '0', relief: '0' });
    if (!shaped) {
      await (await openLayers(page)).getByRole('checkbox', { name: 'Seemarkierungen' }).check();
      await page.keyboard.press('Escape');
    }
    const pixel = await page.evaluate(
      ([x, y, width]) => {
        const { view, viewport } = window.__atlas!;
        return {
          x: viewport.width / 2 + ((x - view!.x) * view!.zoom) / width,
          y: viewport.height / 2 - ((y - view!.y) * view!.zoom) / width,
        };
      },
      [...point, WIDTH],
    );
    await page.mouse.click(pixel.x, pixel.y);
    const title = inspector(page).getByRole('heading', { name: 'Wörthersee', exact: true });
    const outline = () => page.evaluate(() => window.__atlas?.explorerTiles);
    await expect(title).toBeVisible();
    await expect.poll(outline).toEqual(lakes.map(({ tile }) => tile));
    await expect.poll(() => current(page).get('place')).toBe('lake:Wörthersee');
    await inspector(page).getByRole('button', { name: 'Kartenfeld untersuchen' }).click();
    await expect(title).toBeHidden();
    const clicked = hexAt(...point);
    await expect.poll(() => current(page).get('tile')).toBe(tileKey(clicked.q, clicked.r));
    await search(page).fill('Wörthersee');
    await page.getByRole('option', { name: /^Wörthersee · See/ }).click();
    await expect(title).toBeVisible();
    await expect.poll(outline).toEqual(lakes.map(({ tile }) => tile));
  });

  test('fit preserves Tirol and Back and Forward traverse the hex drill-down', async ({ page }) => {
    await go(page, edition);
    await search(page).fill('Tirol');
    await page.getByRole('option', { name: /^Tirol.* · Bundesland/ }).click();
    const area = page.getByRole('complementary', { name: 'Tirol', exact: true });
    await expect(area).toBeVisible();
    const region = current(page).get('region');
    const outline = await page.evaluate(() => window.__atlas?.explorerTiles);
    expect(outline?.length).toBeGreaterThan(1);
    const zoomed = await page.evaluate(() => window.__atlas!.view!.zoom);
    await page.getByRole('button', { name: 'Gesamte Karte anzeigen' }).click();
    await expect(area).toBeVisible();
    expect(current(page).get('region')).toBe(region);
    await expect.poll(() => page.evaluate(() => window.__atlas?.explorerTiles)).toEqual(outline);
    await expect.poll(() => page.evaluate(() => window.__atlas!.view!.zoom)).toBeLessThan(zoomed);
    const inspect = area.getByRole('button', { name: /^Kartenfeld -?\d+_-?\d+ untersuchen$/u });
    const target = (await inspect.innerText()).match(/-?\d+_-?\d+/u)![0];
    await inspect.click();
    await expect.poll(() => current(page).get('tile')).toBe(target);
    await expect(inspector(page)).toBeVisible();
    await page.goBack();
    await expect(area).toBeVisible();
    await expect.poll(() => current(page).get('region')).toBe(region);
    await expect.poll(() => page.evaluate(() => window.__atlas?.explorerTiles)).toEqual(outline);
    await page.goForward();
    await expect(inspector(page)).toBeVisible();
    await expect(area).toBeHidden();
  });

  test('Vaduz Arbeit shows one sentence for the missing labour data', async ({ page }) => {
    await go(page, edition, { city: vaduz, cityTab: 'work' });
    await expect(city(page).getByRole('heading', { name: 'Vaduz', exact: true })).toBeVisible();
    await expect(city(page).getByRole('tabpanel')).toHaveText(
      'Für Liechtenstein liegen keine Arbeitsmarktdaten vor.',
    );
  });

  test('phone City View offers the map’s real layer switches under Karte', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await go(page, edition, { city: graz });
    await city(page)
      .getByRole('button', { name: 'Kartenoptionen · Ansicht, Ebenen und Legende' })
      .click();
    const controls = city(page).locator('#city-map-controls');
    await controls.getByText('Ebenen', { exact: true }).click();
    const borders = controls.getByRole('checkbox', { name: 'Landesgrenzen' });
    await expect(borders).not.toBeChecked();
    await borders.check();
    await expect.poll(() => current(page).get('borders')).toBe('1');
    await borders.press('Escape');
    await expect(controls).toBeHidden();
    await city(page).getByRole('button', { name: 'Gemeindeprofil schließen' }).click();
    await expect(
      (await openLayers(page)).getByRole('checkbox', { name: 'Landesgrenzen' }),
    ).toBeChecked();
  });
});
