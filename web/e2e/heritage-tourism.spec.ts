import { openLayers } from './legend';
import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type {} from '../src/app/app';
import type { TileIndex, UnescoFeature } from '../src/app/core/release/release';

const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const release: string | undefined = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).at
  : undefined;
const featureFile = new URL(`${release}/tiles/unesco-features.json`, releases);
const available = release && existsSync(featureFile);

test('shows the Vienna World Heritage component and toggles UNESCO markers on the heritage lens', async ({
  page,
}) => {
  test.skip(!available, 'Requires the Austria heritage release');
  const features: UnescoFeature[] = JSON.parse(readFileSync(featureFile, 'utf8'));
  const index: TileIndex = JSON.parse(
    readFileSync(new URL(`${release}/tiles/index.json`, releases), 'utf8'),
  );
  const vienna = features.find(({ id }) => id === '1033')!;
  await page.goto(
    `/?release=at&lens=heritage&tile=${index.q[vienna.tile]}_${index.r[vienna.tile]}`,
  );
  const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
  await expect(inspector.getByText('Historic Centre of Vienna', { exact: true })).toBeVisible();
  const toggle = (await openLayers(page)).getByRole('checkbox', { name: 'World Heritage markers' });
  await expect(toggle).toBeChecked();
  const before = await page.evaluate(() => window.__atlas!.renderedFrames);
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  await expect
    .poll(() => page.evaluate(() => window.__atlas!.renderedFrames))
    .toBeGreaterThan(before);
  await expect(inspector.getByText('Historic Centre of Vienna', { exact: true })).toBeVisible();
});

test('loads the winter intensity lens with the season and missing-data legend', async ({
  page,
}) => {
  test.skip(!available, 'Requires the Austria tourism release');
  await page.goto('/?release=at&lens=tourism-winter-intensity');
  await expect
    .poll(() => page.evaluate(() => window.__atlas?.lens))
    .toBe('tourism-winter-intensity');
  await expect(
    (await openLayers(page)).getByRole('checkbox', { name: 'World Heritage markers' }),
  ).not.toBeChecked();
  const legend = page.locator('.legend');
  await expect(legend).toContainText('Nights per resident · Winter 2024/25');
  await expect(legend).toContainText('No data');
});

test('shows a reported intensity and a missing municipality in Explorer', async ({ page }) => {
  test.skip(!available, 'Requires the Austria tourism release');
  await page.goto('/?release=at&explorer=municipality');
  const explorer = page.getByRole('region', { name: 'Explorer', exact: true });
  const grid = explorer.getByRole('grid');
  await explorer
    .getByRole('group', { name: 'Columns' })
    .getByRole('button', { name: 'Culture & tourism' })
    .click();
  const header = grid.getByRole('columnheader', { name: /^Winter stays \/ resident/ });
  const method = header.getByRole('button', { name: 'Method for Winter stays / resident' });
  await method.press('Enter');
  await expect(explorer.locator('#explorer-value-details:popover-open')).toContainText(
    'Nights per resident · Winter 2024/25',
  );
  await page.keyboard.press('Escape');
  const headers = await grid.getByRole('columnheader').allTextContents();
  const column = headers.findIndex((name) => name.includes('Winter stays / resident'));
  expect(column).toBeGreaterThan(0);
  const filter = explorer.getByRole('searchbox', { name: 'Filter by name' });
  await filter.fill('Ischgl');
  const ischgl = grid.locator('[data-unit="AT:gem:2026:70608"]');
  await expect(ischgl.getByRole('gridcell').nth(column)).toHaveText('838.69');
  await filter.fill('Großhöflein');
  const grosshoeflein = grid.locator('[data-unit="AT:gem:2026:10303"]');
  const missing = grosshoeflein
    .getByRole('gridcell')
    .nth(column)
    .getByRole('button', { name: 'Missing', exact: true });
  await expect(missing).toHaveText('—');
  await missing.click();
  await expect(explorer.locator('#explorer-value-details:popover-open')).toHaveText('Missing');
});

test('labels intersecting UNESCO sites and shows a single season as its observed count', async ({
  page,
}) => {
  // The UNESCO City View section arrived with at-2026.6 .r2; every later facts edition has it.
  const edition = Number(/^at-2026\.(\d+)/.exec(release)?.[1] ?? 0);
  const revised = /\.r(?:[2-9]|[1-9]\d+)$/.test(release);
  test.skip(
    !available || (edition < 7 && !revised),
    'Requires Austria at-2026.6 revision 2 or later',
  );
  const city = page.getByRole('complementary', { name: 'Municipality profile' });
  await page.goto('/?release=at&city=AT%3Agem%3A2026%3A50301');
  await city.getByRole('tab', { name: 'Culture & tourism' }).click();
  await expect(
    city.getByRole('heading', {
      name: 'World Heritage sites in tiles overlapping the municipality',
    }),
  ).toBeVisible();
  await expect(city.locator('ul.unesco')).toContainText('Historic Centre of the City of Salzburg');

  await page.goto('/?release=at&city=AT%3Agem%3A2026%3A10426');
  await city.getByRole('tab', { name: 'Culture & tourism' }).click();
  await expect(city.getByText('5,141', { exact: true })).toBeVisible();
  const combined = city.locator('[data-compare="nightsPerResident"]');
  await expect(combined.locator('strong')).toHaveText('–');
  await expect(combined.locator('.compare-national')).toHaveCount(0);
});
