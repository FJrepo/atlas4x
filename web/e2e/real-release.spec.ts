import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import type {} from '../src/app/app';
import type {
  CountryShares,
  Lens,
  Manifest,
  Metric,
  MetricData,
  TileIndex,
} from '../src/app/core/release/release';
import { fogTiles } from '../src/app/core/release/tile-coverage';
import { LIGHT_THEME } from '../src/app/map/map-theme';
import { foggedFill } from './canvas-pixels';
import { checkAllLegends } from './legend';

const externalDirectory = process.env['ATLAS_REAL_RELEASE_DIR'];
const releaseRoot = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releaseRoot);
const fixtureAlias = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).fixture
  : undefined;
const installedFixture = [fixtureAlias, 'fixture-2026.2+rules-0.2.0', 'fixture-2026.0+facts']
  .map((id) => new URL(`${id}/`, releaseRoot))
  .find((dir) => existsSync(new URL('manifest.json', dir)));
const directory = externalDirectory
  ? pathToFileURL(resolve(externalDirectory) + '/')
  : installedFixture;

test('opens the real release, switches all lenses and inspects a tile and sources', async ({
  page,
}) => {
  test.skip(!directory, 'The published fixture is optional');
  const manifestFile = new URL('manifest.json', directory!);
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as Manifest;
  const releaseId = manifest.releaseId;
  if (externalDirectory) {
    await page.route(`**/releases/${encodeURIComponent(releaseId)}/**`, async (route) => {
      const path = new URL(route.request().url()).pathname.split(
        `/${encodeURIComponent(releaseId)}/`,
      )[1];
      const file = decodeURIComponent(path);
      if (file === 'manifest.json' || Object.hasOwn(manifest.files, file)) {
        await route.fulfill({ path: fileURLToPath(new URL(path, directory!)) });
      } else {
        await route.fulfill({ status: 404 });
      }
    });
  }
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    const optionalIndexMissing =
      message.location().url.endsWith('/releases/index.json') && message.text().includes('404');
    if (message.type() === 'error' && !optionalIndexMissing) errors.push(message.text());
  });

  const release = !externalDirectory && releaseId === fixtureAlias ? 'fixture' : releaseId;
  await page.goto(`/?release=${encodeURIComponent(release)}`);
  await expect
    .poll(() => page.evaluate(() => window.__atlas))
    .toMatchObject({
      ready: true,
      releaseId,
      tileCount: 390,
    });
  const lenses = JSON.parse(readFileSync(new URL('lenses.json', directory!), 'utf8')) as Lens[];
  const phase0Release = releaseId === 'fixture-2026.1+rules-0.1.0';
  expect(lenses.length).toBeGreaterThanOrEqual(9);
  if (/^fixture-2026\.[234]\+/.test(releaseId)) {
    await page.getByRole('button', { name: 'Data & edition' }).click();
    const totals = page.locator('#vintage-details .coverage-totals');
    await expect(totals.locator('.coverage-label')).toHaveText('Full coverage:');
    await expect(totals.locator('dt')).toHaveText(['Population', 'GDP']);
    await expect(totals.getByRole('definition')).toHaveText([
      '475,380 people',
      '€23.8 bn (partial)',
    ]);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Deutsch' }).click();
    await page.getByRole('button', { name: 'Datenstand & Ausgabe' }).click();
    await expect(totals.locator('.coverage-label')).toHaveText('Vollabdeckung:');
    await expect(totals.locator('dt')).toHaveText(['Bevölkerung', 'BIP']);
    await expect(totals.getByRole('definition')).toHaveText([
      '475.380 Personen',
      '23,8 Mrd. € (teilweise)',
    ]);
    const metrics = JSON.parse(
      readFileSync(new URL('metrics.json', directory!), 'utf8'),
    ) as Metric[];
    const population = metrics.find(({ id }) => id === 'pop.total')!;
    const topic = page.locator('#vintage-details .vintage-topic').filter({
      has: page.locator('summary').filter({ hasText: /^Bevölkerung/ }),
    });
    await topic.locator('summary').click();
    const populationRow = topic.locator('.vintage-periods > div').filter({
      has: page.getByText(population.label.de, { exact: true }),
    });
    await expect(populationRow).toBeVisible();
    await expect(populationRow.locator('dd')).toContainText('1. Jänner 2026');
    await expect(populationRow.locator('dd')).not.toContainText(/\d{4}-\d{2}-\d{2}/);
    await page.keyboard.press('Escape');
  }
  if (phase0Release) {
    const tiles = JSON.parse(readFileSync(new URL('tiles/index.json', directory!), 'utf8')) as Pick<
      TileIndex,
      'count' | 'role'
    > & { q: number[]; r: number[] };
    const sharesFile = 'tiles/country-shares.json';
    const shares: CountryShares | undefined = manifest.files[sharesFile]
      ? JSON.parse(readFileSync(new URL(sharesFile, directory!), 'utf8'))
      : undefined;
    const fog = fogTiles(tiles, manifest.countries, shares);
    const { values } = JSON.parse(
      readFileSync(new URL('tiles/terrain.class.json', directory!), 'utf8'),
    ) as MetricData;
    const metrics = JSON.parse(
      readFileSync(new URL('metrics.json', directory!), 'utf8'),
    ) as Metric[];
    const scale = metrics.find(({ id }) => id === 'terrain.class')!.scale;
    if (scale.type !== 'categorical') throw new Error('Terrain must be categorical');
    // Vaduz (548_617) has 44.04% LI coverage. The Bavarian tile (555_624) has no country shares.
    for (const [index, fogged] of [
      [171, false],
      [301, true],
    ] as const) {
      const color = scale.categories.find(({ code }) => code === values[index])!.color;
      await expect
        .poll(() => page.evaluate((i) => window.__atlas?.debugFill(i), index))
        .toBe(fogged ? foggedFill(tiles, index, color, LIGHT_THEME, false, fog) : color);
    }
  }
  await checkAllLegends(page, lenses);
  await expect(page.getByRole('combobox', { name: 'Orte suchen' })).toBeEnabled();

  await page.getByRole('button', { name: 'English' }).click();
  const search = page.getByRole('combobox', { name: 'Search places' });
  await search.fill('Bregenz');
  await expect(page.getByRole('option', { name: /^Bregenz · Municipality/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('.map-canvas').focus();
  await page.keyboard.press('ArrowRight');
  const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
  await expect(inspector.locator('.tile-id')).toHaveText(/^\s*Map tile -?\d+_-?\d+\s*$/);
  await expect.poll(() => page.evaluate(() => window.__atlas?.selected)).toMatch(/^-?\d+_-?\d+$/);

  await page.getByRole('button', { name: 'About & sources' }).click();
  const credits = page.getByRole('dialog', { name: 'About & sources' });
  await expect(credits).toBeVisible();
  await expect(credits.getByRole('link').first()).toBeVisible();
  expect(errors).toEqual([]);
});
