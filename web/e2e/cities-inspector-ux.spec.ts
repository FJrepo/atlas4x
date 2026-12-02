import { openPhoneSearch } from './masthead';
import { existsSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';

const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const edition = existsSync(aliases) ? (JSON.parse(readFileSync(aliases, 'utf8')).at as string) : '';
const available = edition && existsSync(new URL(`${edition}/features/lakes.json`, releases));
const graz = 'AT:gem:2026:60101';
const tirol = 'AT:state:2026:7';

test.skip(!available, 'Requires the installed Austria rules release');
test.use({ locale: 'de-AT', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });

const inspector = (page: Page) => page.getByRole('complementary', { name: 'Felddetails' });
const profile = (page: Page) => page.getByRole('complementary', { name: 'Gemeindeprofil' });
const explorer = (page: Page) => page.getByRole('region', { name: 'Explorer', exact: true });
const search = (page: Page) => page.getByRole('combobox', { name: 'Orte suchen' });
const openExplorer = (page: Page) =>
  page.getByRole('button', { name: 'Explorer', exact: true }).click();
const openCities = (page: Page) =>
  page.getByRole('button', { name: 'Städte', exact: true }).click();
const urlParam = (page: Page, key: string) => new URL(page.url()).searchParams.get(key);
const read = <T>(file: string): T =>
  JSON.parse(readFileSync(new URL(`${edition}/${file}`, releases), 'utf8'));

async function go(page: Page, params: Record<string, string> = {}) {
  await page.goto('/?' + new URLSearchParams({ release: 'at', ...params }));
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
}

test('Cities keeps Traun selected, outlined and named on the map and on reload', async ({
  page,
}) => {
  await go(page);
  await openCities(page);
  await page.getByRole('searchbox', { name: 'Gemeindename' }).fill('Traun');
  const showOnMap = page.getByRole('button', { name: 'Auf der Karte zeigen · Traun', exact: true });
  await expect(showOnMap.locator('svg')).toBeVisible();
  expect((await showOnMap.boundingBox())!.height).toBeGreaterThanOrEqual(24);
  await showOnMap.click();
  const units = read<{ id: string[]; name: string[]; tiles: number[][] }>(
    'explorer/municipality/units.json',
  );
  const traun = units.name.indexOf('Traun');
  const check = async () => {
    await expect(
      inspector(page).getByRole('heading', { name: 'Traun', exact: true }),
    ).toBeVisible();
    await expect(inspector(page).locator('.tile-id')).toHaveText('Kartenfeld 604_647');
    await expect(inspector(page).locator('.tile-admin-status')).toHaveText('Stadtgemeinde');
    await expect(inspector(page).locator('.tile-admin [title="Bezirk"]')).toHaveText('Linz-Land');
    await expect(inspector(page).locator('.tile-admin [title="Bundesland"]')).toHaveText(
      'Oberösterreich',
    );
    await expect(inspector(page).locator('.tile-majority')).toHaveText(
      'Größter Gemeindeanteil im Kartenfeld: Leonding',
    );
    const reach = inspector(page).getByRole('button', { name: 'Bewegungsreichweite' });
    const openProfile = inspector(page).getByRole('button', { name: 'Stadtprofil Traun' });
    const [reachBox, profileBox] = await Promise.all([
      reach.boundingBox(),
      openProfile.boundingBox(),
    ]);
    expect(reachBox!.y + reachBox!.height / 2).toBeCloseTo(
      profileBox!.y + profileBox!.height / 2,
      0,
    );
    await expect.poll(() => urlParam(page, 'place')).toBe(units.id[traun]);
    await expect
      .poll(async () =>
        (await page.evaluate(() => window.__atlas?.explorerTiles ?? [])).toSorted((a, b) => a - b),
      )
      .toEqual(units.tiles[traun].toSorted((a, b) => a - b));
  };
  await check();
  await page.reload();
  await check();
  await openExplorer(page);
  const panel = explorer(page);
  await expect(
    panel
      .getByRole('row', { selected: true })
      .getByRole('gridcell', { name: 'Traun', exact: true }),
  ).toBeInViewport();
  await expect(panel.locator('.pinned-row')).toHaveCount(0);
});

test('Bodensee search outlines the published extent and scopes the lake reading to the field', async ({
  page,
}) => {
  await go(page);
  await search(page).fill('Bodensee');
  await page.getByRole('option', { name: 'Bodensee (Lake Constance) · See · teils CH/DE' }).click();
  await expect(
    inspector(page).getByRole('heading', { name: 'Bodensee', exact: true }),
  ).toBeVisible();
  await expect(inspector(page).locator('.tile-admin')).toHaveText('See · teils CH/DE');
  await expect(inspector(page).getByText('Seefläche in diesem Kartenfeld')).toBeVisible();
  const lakes = read<{ name: string; tile: number }[]>('features/lakes.json');
  await expect
    .poll(() => page.evaluate(() => window.__atlas?.explorerTiles))
    .toEqual(lakes.filter(({ name }) => name === 'Bodensee').map(({ tile }) => tile));
  await expect(inspector(page).getByText(/^Bodensee · [\d,]+ km²$/)).toBeVisible();
  await page.reload();
  await expect(
    inspector(page).getByRole('heading', { name: 'Bodensee', exact: true }),
  ).toBeVisible();
  await expect(
    inspector(page).getByRole('button', { name: /(?:Stadt|Gemeinde)profil/ }),
  ).toHaveCount(0);
});

test('Hallein hover and click use the same identity whilst the hover labels its field', async ({
  page,
}) => {
  await go(page, { view: '4553857,2734677,35' });
  const target = () =>
    page.evaluate(() => window.__atlas?.visiblePlaceTargets.find(({ name }) => name === 'Hallein'));
  await expect.poll(target).toBeDefined();
  const { text } = (await target())!;
  const x = (text.left + text.right) / 2;
  const y = (text.top + text.bottom) / 2;
  await page.mouse.move(x, y);
  await expect(page.locator('.tooltip-place')).toHaveText('Hallein');
  await expect(page.locator('.map-tooltip')).toContainText('Adnet · Kartenfeld 595_632');
  await expect(page.locator('.tooltip-tile')).toHaveText('Kartenfeld 595_632');
  await page.mouse.click(x, y);
  await expect(profile(page).getByRole('heading', { name: 'Hallein', exact: true })).toBeVisible();
});

test('the field heading opens its municipality profile', async ({ page }) => {
  await go(page, { tile: '595_632' });
  await expect(inspector(page).getByRole('heading', { name: 'Adnet', exact: true })).toBeVisible();
  await inspector(page).getByRole('button', { name: 'Gemeindeprofil Adnet' }).click();
  await expect(profile(page).getByRole('heading', { name: 'Adnet', exact: true })).toBeVisible();
  await expect(inspector(page)).toHaveCount(0);
});

test('Explorer states the total geographic coverage and opens a state or district scope from the map', async ({
  page,
}) => {
  await go(page);
  await openExplorer(page);
  await expect(explorer(page).locator('.result')).toHaveText(
    '2.249 Gemeinden · 2.092 in Österreich + 157 in CH/LI',
  );
  const regions = explorer(page).locator('.region-filter');
  await expect(regions.locator('optgroup')).toHaveCount(3);
  expect(
    await regions
      .locator('optgroup')
      .evaluateAll((groups) => groups.map((group) => group.getAttribute('label'))),
  ).toEqual(['Bundesländer', 'Nachbargebiete (CH/LI)', 'Bezirke']);
  await expect(regions.locator('optgroup[label="Bundesländer"] option')).toHaveCount(9);
  await expect(regions.locator('optgroup[label="Nachbargebiete (CH/LI)"]')).toContainText(
    'Graubünden',
  );
  await expect(explorer(page).getByRole('grid')).toHaveAttribute('aria-rowcount', '2250');
  await openExplorer(page);
  await search(page).fill('Tirol');
  await page.getByRole('option', { name: /^Tirol.* · Bundesland/ }).click();
  await page.getByRole('button', { name: 'Gemeinden in Tirol erkunden' }).click();
  await expect(explorer(page).locator('.result')).toHaveText('277 Gemeinden · Tirol');
  await expect(explorer(page).getByRole('grid')).toHaveAttribute('aria-rowcount', '278');
  await expect.poll(() => urlParam(page, 'parent')).toBe(tirol);
  await page.reload();
  await expect(explorer(page).locator('.result')).toHaveText('277 Gemeinden · Tirol');
  await search(page).fill('Graz-Umgebung');
  await page.getByRole('option', { name: /^Graz-Umgebung · Bezirk/ }).click();
  await page.getByRole('button', { name: 'Gemeinden in Graz-Umgebung erkunden' }).click();
  await expect(explorer(page).locator('.result')).toHaveText('36 Gemeinden · Graz-Umgebung');
});

test('the selected city is pinned only while outside the Explorer results', async ({ page }) => {
  await go(page, { city: graz, explorer: 'municipality', filter: 'Innsbruck' });
  const panel = explorer(page);
  const grid = panel.getByRole('grid');
  const pinned = panel.locator('.pinned-place');
  await expect(pinned.getByText('Auf der Karte', { exact: true })).toBeVisible();
  await expect(pinned.locator('.pinned-row')).toHaveText('Graz');
  await expect(pinned.getByRole('button', { name: 'Auf der Karte zeigen · Graz' })).toBeVisible();
  await expect(panel.locator('.result')).toHaveText('1 Gemeinde · Österreich + Nachbargebiete');
  await expect(grid.locator('.entry')).toHaveCount(1);
  await expect(grid.locator('.entry')).toContainText('Innsbruck');
  await expect(grid.getByText('Graz', { exact: true })).toHaveCount(0);
  await panel.getByRole('searchbox').fill('Graz');
  await expect(pinned).toHaveCount(0);
  await expect(grid.getByRole('row', { selected: true })).toContainText('Graz');
  const units = read<{ name: string[] }>('explorer/municipality/units.json');
  const matches = units.name.filter((name) => name.toLowerCase().includes('graz')).length;
  await expect(grid).toHaveAttribute('aria-rowcount', String(matches + 1));
});

test('Moedling and Modling find Mödling in all three entry points', async ({ page }) => {
  await go(page);
  for (const value of ['Moedling', 'Modling']) {
    await search(page).fill(value);
    await expect(page.getByRole('option', { name: /^Mödling · Gemeinde/ })).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await openExplorer(page);
  const filter = explorer(page).getByRole('searchbox');
  for (const value of ['Moedling', 'Modling']) {
    await filter.fill(value);
    await expect(
      explorer(page).getByRole('grid').getByText('Mödling', { exact: true }),
    ).toBeVisible();
  }
  await openCities(page);
  const directory = page.getByRole('dialog', { name: 'Städte', exact: true });
  for (const value of ['Moedling', 'Modling']) {
    await directory.getByRole('searchbox', { name: 'Gemeindename' }).fill(value);
    await expect(
      directory.getByRole('button', { name: 'Auf der Karte zeigen · Mödling', exact: true }),
    ).toBeVisible();
  }
});

test('Graz GDP is labelled as an estimate and rounded in both languages', async ({ page }) => {
  await go(page, { city: graz });
  const gdp = profile(page).getByRole('region', { name: 'BIP', exact: true });
  await expect(gdp).toContainText('geschätzt aus regionalem BIP');
  // Rounded to the estimate's precision (thousands); the value follows the installed edition.
  await expect(gdp).toContainText(/\d{2,3}\.000\s€ pro Person/u);
  await expect(
    profile(page).getByRole('region', { name: 'Bevölkerung', exact: true }),
  ).not.toContainText('modelliert');
  await page.getByRole('button', { name: 'EN · English' }).click();
  const english = page.getByRole('region', { name: 'GDP', exact: true });
  await expect(english).toContainText('estimated from regional GDP');
  await expect(english).toContainText(/€\d{2,3},000 per person/u);
});

test('sharing Graz on Arbeit restores the clipboard link in a new page', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await go(page, { city: graz });
  await profile(page).getByRole('tab', { name: 'Wirtschaft' }).click();
  await expect.poll(() => urlParam(page, 'cityTab')).toBe('work');
  await page.getByRole('button', { name: 'Teilen', exact: true }).click();
  await expect(page.locator('.share-toast')).toHaveText('Kartenlink kopiert');
  const link = await page.evaluate(() => navigator.clipboard.readText());
  const shared = await context.newPage();
  await shared.goto(link);
  await expect(profile(shared).getByRole('heading', { name: 'Graz', exact: true })).toBeVisible();
  await expect(profile(shared).getByRole('tab', { name: 'Wirtschaft' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(profile(shared).getByRole('tabpanel')).toHaveAttribute('id', 'city-panel-work');
  await shared.close();
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 667 }, isMobile: true, hasTouch: true });

  test('Traun shows the tile relation and keeps both place actions on one row', async ({
    page,
  }) => {
    await go(page);
    await openCities(page);
    await page.getByRole('searchbox', { name: 'Gemeindename' }).fill('Traun');
    const showOnMap = page.getByRole('button', {
      name: 'Auf der Karte zeigen · Traun',
      exact: true,
    });
    await expect(showOnMap.locator('svg')).toBeVisible();
    expect((await showOnMap.boundingBox())!.height).toBeGreaterThanOrEqual(24);
    await showOnMap.tap();
    const tile = inspector(page);
    await expect(tile.locator('.tile-id')).toHaveText('Kartenfeld 604_647');
    await expect(tile.locator('.tile-admin-status')).toHaveText('Stadtgemeinde');
    await expect(tile.locator('.tile-majority')).toHaveText(
      'Größter Gemeindeanteil im Kartenfeld: Leonding',
    );
    const reach = tile.getByRole('button', { name: 'Bewegungsreichweite' });
    const openProfile = tile.getByRole('button', { name: 'Stadtprofil Traun' });
    const [reachBox, profileBox] = await Promise.all([
      reach.boundingBox(),
      openProfile.boundingBox(),
    ]);
    expect(reachBox!.y + reachBox!.height / 2).toBeCloseTo(
      profileBox!.y + profileBox!.height / 2,
      0,
    );
    await openProfile.tap();
    await expect(profile(page).getByRole('heading', { name: 'Traun', exact: true })).toBeVisible();
  });

  test('City View leaves a usable map strip and working lens and legend controls', async ({
    page,
  }) => {
    await go(page, { city: graz });
    await expect(profile(page).getByRole('heading', { name: 'Graz', exact: true })).toBeVisible();
    const mapStrip = page.locator('.map-space');
    const city = profile(page);
    const toggle = city.getByRole('button', {
      name: 'Kartenoptionen · Ansicht, Ebenen und Legende',
    });
    const lens = city.getByRole('combobox', { name: 'Kartenansichten' });
    const legend = city.locator('#legend-body');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(lens).toHaveCount(0);
    await expect(mapStrip.locator('.map-tools .zoom-tools')).toBeVisible();
    await expect(mapStrip.locator('.map-meta, select')).toHaveCount(0);
    await expect
      .poll(async () => (await page.locator('.map-space').boundingBox())?.height ?? 0)
      .toBeGreaterThanOrEqual(128);
    await toggle.tap();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(lens).toBeInViewport({ ratio: 1 });
    await expect(legend).toBeVisible();
    await lens.selectOption('population');
    await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('population');
    await expect(lens).toHaveValue('population');
    await lens.press('Escape');
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(profile(page).getByRole('heading', { name: 'Graz', exact: true })).toBeVisible();
  });

  test('the Tirol action brings the scoped Explorer sheet forward and closes back to the region', async ({
    page,
  }) => {
    await go(page);
    await openPhoneSearch(page);
    await search(page).fill('Tirol');
    await page.getByRole('option', { name: /^Tirol.* · Bundesland/ }).tap();
    const area = page.getByRole('complementary', { name: 'Tirol', exact: true });
    await area.getByRole('button', { name: 'Gemeinden in Tirol erkunden' }).tap();
    await expect(explorer(page).locator('.result')).toHaveText('277 Gemeinden · Tirol');
    await expect(area).toBeHidden();
    await explorer(page).getByRole('button', { name: 'Explorer schließen' }).tap();
    await expect(area).toBeVisible();
  });
});
