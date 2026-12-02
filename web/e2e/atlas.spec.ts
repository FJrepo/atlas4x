import { openHeaderOptions } from './masthead';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { STRESS_RELEASE, stressRelease } from '../scripts/stress-release.mjs';
import { center, tileKey, WIDTH } from '../src/app/core/grid/grid';
import type { Lens, Manifest, Metric, MetricData, TileRole } from '../src/app/core/release/release';
import { NO_VALUE, OUTSIDE } from '../src/app/map/palette';
import type {} from '../src/app/app';
import { LIGHT_THEME } from '../src/app/map/map-theme';
import { foggedFill } from './canvas-pixels';
import { checkAllLegends, chooseLens, openLayers } from './legend';

const manifestUrl = new URL('../../data/releases/mock-0.1/manifest.json', import.meta.url);
const read = <T>(path: string): T =>
  JSON.parse(readFileSync(new URL(path, manifestUrl), 'utf8')) as T;
const query = (url: string, key: string) => new URL(url).searchParams.get(key);

test('an empty city query leaves the map in its regular layout', async ({ page }) => {
  await page.goto('/?release=mock-0.1&city=&cityTab=economy');
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
  const workspace = page.locator('.workspace');
  await expect(workspace).not.toHaveClass(/\b(?:city-open|drawer-open)\b/);
  await expect(workspace.locator('app-city-panel')).toHaveCount(0);
  await expect.poll(() => query(page.url(), 'city')).toBeNull();
});

test(
  'the map keeps rendering after zoom without requestIdleCallback',
  { tag: '@smoke' },
  async ({ page }) => {
    await page.addInitScript(() => Reflect.deleteProperty(window, 'requestIdleCallback'));
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/?release=mock-0.1');
    await expect
      .poll(() => page.evaluate(() => window.__atlas?.renderedFrames ?? 0))
      .toBeGreaterThan(0);
    expect(await page.evaluate(() => typeof window.requestIdleCallback)).toBe('undefined');
    const before = await page.evaluate(() => window.__atlas!.renderedFrames);
    const zoom = await page.evaluate(() => window.__atlas!.view!.zoom);
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await expect.poll(() => page.evaluate(() => window.__atlas!.view!.zoom)).toBeGreaterThan(zoom);
    await expect
      .poll(() => page.evaluate(() => window.__atlas!.renderedFrames))
      .toBeGreaterThan(before);
    expect(errors).toEqual([]);
  },
);

test(
  'shows linked OSM credit on the public map and complete attribution in About',
  { tag: '@smoke' },
  async ({ page }) => {
    await page.goto('/?release=mock-0.1-public');
    await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
    const credit = page.getByRole('link', { name: '© OpenStreetMap contributors' });
    await expect(credit).toBeInViewport();
    await expect(credit).toHaveAttribute('href', 'https://www.openstreetmap.org/copyright');
    await expect(page.getByRole('dialog')).toBeHidden();

    await chooseLens(page, 'Elevation');
    await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('elevation');
    await page.setViewportSize({ width: 360, height: 800 });
    await openHeaderOptions(page);
    await page.getByRole('button', { name: 'Help', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Help' })).toBeVisible();
    await page.keyboard.press('Escape');
    const sources = page.getByRole('link', { name: 'About & sources' });
    await expect(credit).toBeInViewport();
    await sources.click();

    const about = page.getByRole('dialog', { name: 'About & sources' });
    const osmSource = about.locator('#source-osm');
    await expect(about).toBeVisible();
    await expect(osmSource.getByText('© OpenStreetMap contributors')).toBeVisible();
    await expect(osmSource.getByRole('link', { name: 'ODbL-1.0' })).toHaveAttribute(
      'href',
      'https://opendatacommons.org/licenses/odbl/1-0/',
    );
    await expect(
      about.getByText('Synthetic public fixture. No OpenStreetMap data is included.'),
    ).toBeVisible();
    await expect(
      about.getByText('Example change note: clipped, reprojected and aggregated by Atlas4X.'),
    ).toBeVisible();
    await about.getByRole('button', { name: 'Close' }).click();
    await expect(sources).toBeFocused();
  },
);

function mockTileWithEasternNeighbour() {
  const tiles = read<{
    q: number[];
    r: number[];
    country: string[];
    role: TileRole[];
    count: number;
  }>('tiles/index.json');
  const populations = read<{ values: (number | null)[] }>('tiles/pop.total.json').values;
  const tile = tiles.q.findIndex(
    (q, index) =>
      q === 552 &&
      tiles.country[index] === 'AT' &&
      (populations[index] ?? 0) > 0 &&
      tiles.q[index + 1] === q + 1 &&
      tiles.r[index + 1] === tiles.r[index],
  );
  expect(tile).toBeGreaterThanOrEqual(0);
  const key = tileKey(tiles.q[tile], tiles.r[tile]);
  return { tiles, populations, tile, key };
}

test(
  'loads deep-linked inspector metrics on demand and follows their sources',
  { tag: '@smoke' },
  async ({ page }) => {
    const { tile, key, populations } = mockTileWithEasternNeighbour();
    const metrics = read<Metric[]>('metrics.json');
    const errors: string[] = [];
    const metricRequests: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
      const metric = new URL(request.url()).pathname.match(/\/tiles\/(.+\..+)\.json$/)?.[1];
      if (metric) metricRequests.push(metric);
    });

    await page.goto(`/?release=mock-0.1&tile=${key}`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.evaluate(() => window.__atlas?.selected)).toBe(key);
    const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
    await expect(inspector.getByText('Austria (AT)', { exact: true })).toHaveCount(0);
    const groups = inspector.locator('.metric-group > summary > span:first-child');
    await expect(groups).toHaveText(['Terrain', 'Population', 'Economy']);
    // Load the active terrain rows, collapsed previews and the field badge's built-up share.
    await expect
      .poll(() => metricRequests.toSorted())
      .toEqual([
        'built.share',
        'forest.share',
        'gdp.total',
        'glacier.share',
        'lowland.share',
        'pop.total',
        'terrain.class',
        'terrain.relief',
        'water.share',
      ]);
    await groups
      .filter({ hasText: /^Population$/ })
      .locator('..')
      .focus();
    await page.keyboard.press('Enter');
    await expect(inspector.getByText('Under 18', { exact: true })).toBeVisible();
    await expect(groups.filter({ hasText: /^Terrain$/ }).locator('../..')).toHaveAttribute(
      'open',
      '',
    );
    await expect(inspector.getByText('Mean elevation', { exact: true })).toBeHidden();
    expect(metricRequests).not.toContain('elev.mean');
    await inspector.getByText('Elevation and slope', { exact: true }).click();
    await expect(inspector.getByText('Mean elevation', { exact: true })).toBeVisible();
    await expect
      .poll(() => metricRequests.filter((id) => id === 'elev.mean'))
      .toEqual(['elev.mean']);
    const population = inspector
      .locator('.metric-row')
      .filter({ has: page.getByText('Population', { exact: true }) });
    // Tile populations are allocated by area: whole numbers marked with "≈".
    await expect(population.locator('.metric-value')).toHaveText(
      `≈ ${Math.round(populations[tile]!).toLocaleString('en')} people`,
    );
    await expect(inspector.locator('.metric-row')).toHaveCount(metrics.length - 1);
    await expect(
      inspector.getByRole('button', { name: 'Method & sources: Terrain class', exact: true }),
    ).toHaveAttribute('aria-controls', 'metric-details-terrain.class');
    expect(metricRequests).toContain('pop.under18');
    expect(metricRequests.filter((id) => id === 'terrain.class')).toEqual(['terrain.class']);
    expect(metricRequests).not.toContain('gdp.industry');
    await groups.filter({ hasText: /^Economy$/ }).click();
    await expect(inspector.getByText('GDP', { exact: true })).toBeVisible();
    // The row label renders before its column is fetched.
    await expect
      .poll(() => metricRequests.filter((id) => id === 'gdp.industry'))
      .toEqual(['gdp.industry']);
    expect(metricRequests.filter((id) => id === 'built.area')).toEqual(['built.area']);

    // Method and sources sit behind a per-value disclosure (progressive disclosure).
    await inspector
      .getByRole('button', { name: 'Method & sources: Population', exact: true })
      .click();
    const source = inspector.getByRole('link', { name: 'Atlas4X Synthetic Fixture' }).first();
    await source.click();
    const credits = page.getByRole('dialog', { name: 'About & sources' });
    await expect(credits.getByText('CC0-1.0')).toBeVisible();
    await expect(credits.locator('#source-synthetic')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(source).toBeFocused();
    await page.getByRole('button', { name: 'About & sources' }).click();
    await expect(credits.getByRole('link', { name: 'Atlas4X Synthetic Fixture' })).toBeVisible();
    expect(errors).toEqual([]);
  },
);

test('opens a deep-linked tile, navigates the map and restores the selected lens and view', async ({
  page,
}) => {
  // Checks the CLI palette (light theme) fills; the night palette is covered by look.spec.ts.
  await page.addInitScript(() => localStorage.setItem('atlas4x.theme', 'light'));
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { tiles, tile, key } = mockTileWithEasternNeighbour();
  const east = tileKey(tiles.q[tile] + 1, tiles.r[tile]);
  const crossingCount = read<{ tile: number[] }>('edges/crossings.json').tile.length;
  expect(crossingCount).toBeGreaterThan(0);

  await page.goto(`/?release=mock-0.1&tile=${key}`, { waitUntil: 'domcontentloaded' });
  await expect
    .poll(() => page.evaluate(() => window.__atlas))
    .toMatchObject({
      ready: true,
      releaseId: 'mock-0.1',
      lens: 'terrain',
      selected: key,
      tileCount: tiles.count,
      corridorsVisible: false,
      crossingCount: 0,
    });
  await expect(page.getByRole('link', { name: '© OpenStreetMap contributors' })).toHaveCount(0);
  const fogTile = tiles.role.indexOf('fog');
  expect(fogTile).toBeGreaterThanOrEqual(0);
  const terrain = read<MetricData>('tiles/terrain.class.json').values[fogTile];
  const metrics = read<Metric[]>('metrics.json');
  const terrainScale = metrics.find(({ id }) => id === 'terrain.class')!.scale;
  if (terrainScale.type !== 'categorical') throw new Error('Expected categorical terrain');
  const categoryColor = terrainScale.categories.find(({ code }) => code === terrain)!.color;
  await expect
    .poll(() => page.evaluate((index) => window.__atlas?.debugFill(index), fogTile))
    .toBe(foggedFill(tiles, fogTile, categoryColor, LIGHT_THEME));
  const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
  const populationGroup = inspector.locator('.metric-group').filter({
    has: page.getByText('Population', { exact: true }),
  });
  await populationGroup.locator('summary').press('Enter');
  await expect(populationGroup).toHaveAttribute('open', '');

  const legend = page.getByRole('region', { name: 'Map legend' });
  const canvas = page.locator('.map-canvas canvas');
  const withoutCorridors = await canvas.screenshot();
  const corridors = (await openLayers(page)).getByRole('checkbox', {
    name: 'Tile crossings (corridors)',
  });
  await expect(corridors).not.toBeChecked();
  await corridors.check();
  await page.keyboard.press('Escape');
  await expect
    .poll(() => page.evaluate(() => window.__atlas))
    .toMatchObject({ corridorsVisible: true, crossingCount });
  await expect.poll(async () => (await canvas.screenshot()).equals(withoutCorridors)).toBe(false);
  await openLayers(page);
  await corridors.uncheck();
  await expect
    .poll(() => page.evaluate(() => window.__atlas))
    .toMatchObject({ corridorsVisible: false, crossingCount });

  await page.keyboard.press('Escape');
  const canvasHost = page.getByRole('region', { name: 'Map', exact: true });
  await canvasHost.focus();
  await expect(canvasHost).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => page.evaluate(() => window.__atlas?.selected)).toBe(east);
  await expect.poll(() => query(page.url(), 'tile')).toBe(east);
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => window.__atlas?.selected)).toBeNull();
  await expect.poll(() => query(page.url(), 'tile')).toBeNull();

  // Select the same hex by projecting its centre into the linked camera view.
  await expect.poll(() => query(page.url(), 'view')).not.toBeNull();
  const [worldX, worldY] = center(tiles.q[tile], tiles.r[tile]);
  const box = await canvasHost.boundingBox();
  expect(box).not.toBeNull();
  await expect(async () => {
    const { x, y, zoom } = await page.evaluate(() => window.__atlas!.view!);
    await page.mouse.move(
      box!.x + box!.width / 2 + ((worldX - x) / WIDTH) * zoom,
      box!.y + box!.height / 2 - ((worldY - y) / WIDTH) * zoom,
    );
    await expect(page.locator('.map-tooltip')).toContainText(key, { timeout: 750 });
  }).toPass({ timeout: 5_000 });
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.__atlas?.selected)).toBe(key);

  await chooseLens(page, 'Elevation');
  await expect.poll(() => query(page.url(), 'lens')).toBe('elevation');
  await expect(legend.locator('.swatch-label')).toContainText(['500 to 1,000 m']);
  await expect(legend.locator('.legend-unit')).toHaveText('m');
  const previousView = query(page.url(), 'view');
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(() => query(page.url(), 'view')).not.toBe(previousView);

  await chooseLens(page, 'Built-up per capita');
  await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('built-per-capita');
  await expect(legend).toContainText('m² per person');
  await expect(legend.locator('.no-value-symbol')).toBeVisible();
  await expect
    .poll(() => page.evaluate((index) => window.__atlas?.debugFill(index), fogTile))
    .toBe(foggedFill(tiles, fogTile, OUTSIDE, LIGHT_THEME, true));
  await page.getByRole('button', { name: 'Deutsch' }).click();
  await expect(page.getByRole('complementary', { name: 'Felddetails' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Kartenlegende' })).toContainText('m² pro Person');
  await expect(
    page.getByRole('button', { name: /Alle Kartenansichten.*Bebauung pro Kopf/ }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'English' }).click();

  await expect(populationGroup).toHaveAttribute('open', '');

  const linkedView = query(page.url(), 'view');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect
    .poll(() => page.evaluate(() => window.__atlas))
    .toMatchObject({
      ready: true,
      lens: 'built-per-capita',
      selected: key,
    });
  await expect
    .poll(() => page.evaluate(() => window.__atlas?.renderedFrames ?? 0))
    .toBeGreaterThan(0);
  await expect.poll(() => query(page.url(), 'view')).toBe(linkedView);
  expect(errors).toEqual([]);
});

test('shows the unsupported format version before requesting data files', async ({ page }) => {
  const requested: string[] = [];
  await page.route('**/releases/index.json', (route) => {
    requested.push('/releases/index.json');
    return route.fulfill({ json: [] });
  });
  await page.route('**/releases/unknown-version/**', async (route) => {
    requested.push(new URL(route.request().url()).pathname);
    await route.fulfill({ json: { formatVersion: 44 } });
  });
  await page.goto('/?release=unknown-version');
  await expect(page.getByRole('alert')).toHaveText('Unsupported edition format version · 44');
  expect(requested).toEqual(['/releases/unknown-version/manifest.json']);
  expect(await page.evaluate(() => window.__atlas?.ready)).toBe(false);
});

test('opens the local fixture directly and preserves the requested lens when switching editions', async ({
  page,
}) => {
  let indexRequests = 0;
  await page.route('**/releases/aliases.json', (route) => route.fulfill({ status: 404 }));
  await page.route('**/releases/at/manifest.json', (route) => route.fulfill({ status: 404 }));
  await page.route('**/releases/index.json', (route) => {
    indexRequests++;
    return route.fulfill({
      json: [
        { id: 'mock-0.1', title: { en: 'Synthetic fixture', de: 'Synthetische Testregion' } },
        { id: 'mock-0.1-public', title: { en: 'Synthetic fixture', de: 'Öffentliche Testregion' } },
      ],
    });
  });
  await page.goto('/?lens=elevation');
  await expect
    .poll(() => page.evaluate(() => window.__atlas))
    .toMatchObject({ ready: true, releaseId: 'mock-0.1', lens: 'elevation' });
  await page.getByRole('button', { name: 'Data & edition' }).click();
  const picker = page.getByRole('combobox', { name: 'Change edition' });
  await expect(picker).toHaveValue('');
  await expect(picker.locator('option')).toHaveText(['Change edition', 'Synthetic fixture']);
  expect(indexRequests).toBe(1);
  await picker.selectOption('mock-0.1-public');
  await page.waitForURL((url) => url.searchParams.get('release') === 'mock-0.1-public');
  await expect
    .poll(() => page.evaluate(() => window.__atlas))
    .toMatchObject({
      ready: true,
      releaseId: 'mock-0.1-public',
      lens: 'elevation',
    });
});

test('rejects a lens file with the wrong tile count', async ({ page }) => {
  await page.route('**/releases/mock-0.1/tiles/terrain.class.json', (route) =>
    route.fulfill({ json: { metric: 'terrain.class', values: [] } }),
  );
  await page.goto('/?release=mock-0.1');
  const count = read<{ count: number }>('tiles/index.json').count;
  await expect(page.getByRole('alert')).toHaveText(
    `Invalid edition data · tiles/terrain.class.json (count = ${count})`,
  );
});

test('initializes and zooms a 25,000-tile mesh with large release files', async ({ page }) => {
  // Checks the CLI palette (light theme) fills; the night palette is covered by look.spec.ts.
  await page.addInitScript(() => localStorage.setItem('atlas4x.theme', 'light'));
  const files = stressRelease();
  await page.route(`**/releases/${STRESS_RELEASE}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname.split(`/${STRESS_RELEASE}/`)[1];
    const body = Object.hasOwn(files, path) ? files[path] : undefined;
    await route.fulfill(
      body === undefined ? { status: 404 } : { contentType: 'application/json', body },
    );
  });
  await page.goto(`/?release=${STRESS_RELEASE}`);
  await expect
    .poll(() => page.evaluate(() => window.__atlas))
    .toMatchObject({ ready: true, tileCount: 25_000 });
  const fills = await page.evaluate(() => [
    window.__atlas?.debugFill(0),
    window.__atlas?.debugFill(1),
  ]);
  const tiles = JSON.parse(files['tiles/index.json']) as {
    q: number[];
    r: number[];
    role: TileRole[];
  };
  expect(fills).toEqual(
    [OUTSIDE, NO_VALUE].map((color, index) => foggedFill(tiles, index, color, LIGHT_THEME, true)),
  );
  const terrain = await page.evaluate(() => window.__atlas?.debugFill(6000));
  const canvas = page.locator('canvas');
  const terrainImage = await canvas.screenshot();
  await chooseLens(page, 'Elevation');
  await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('elevation');
  expect(await page.evaluate(() => window.__atlas?.debugFill(6000))).not.toBe(terrain);
  expect(
    await page.evaluate(() => [window.__atlas?.debugFill(0), window.__atlas?.debugFill(1)]),
  ).toEqual(fills);
  await expect.poll(async () => (await canvas.screenshot()).equals(terrainImage)).toBe(false);
  await expect.poll(() => query(page.url(), 'view')).not.toBeNull();
  const initialZoom = Number(query(page.url(), 'view')!.split(',')[2]);
  await page.locator('.map-canvas').hover();
  await page.mouse.wheel(0, -350);
  await expect
    .poll(() => Number(query(page.url(), 'view')?.split(',')[2]))
    .toBeGreaterThan(initialZoom);
  await expect(canvas).toBeVisible();
});

test('keeps every mock legend readable in both languages at narrow and wide widths', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto('/?release=mock-0.1');
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
  await checkAllLegends(page, read<Lens[]>('lenses.json'));
});

test('fetches visible line levels after the first map frame and holds detail through small zoom changes', async ({
  page,
}) => {
  const manifest = read<Manifest>('manifest.json');
  const overview = 'lines-lod/overview/rivers.json';
  const municipality = 'lines-lod/detail/borders-municipality.json';
  const unknown = ['extra.json', 'extra.gpkg', 'lines/extra.json', 'explorer/extra.json'];
  const descriptor = {
    levels: [
      {
        id: 'overview',
        minPxPerHex: 0,
        tolerance: 300,
        layers: { rivers: overview, extra: unknown[2] },
      },
      {
        id: 'detail',
        minPxPerHex: 64,
        tolerance: 25,
        layers: { rivers: 'lines/rivers.json', 'borders-municipality': municipality },
      },
    ],
  };
  for (const path of unknown) manifest.files[path] = `sha256:${'0'.repeat(64)}`;
  for (const [path, json] of Object.entries({
    'lines-lod.json': descriptor,
    [overview]: read('lines/rivers.json'),
    [municipality]: { layer: 'borders-municipality', features: [] },
  })) {
    const body = JSON.stringify(json);
    manifest.files[path] = `sha256:${createHash('sha256').update(body).digest('hex')}`;
    await page.route(`**/releases/mock-0.1/${path}`, (route) =>
      route.fulfill({ contentType: 'application/json', body }),
    );
  }
  await page.route('**/releases/mock-0.1/manifest.json', (route) =>
    route.fulfill({ json: manifest }),
  );

  const requested: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname.split('/releases/mock-0.1/')[1];
    if (path) requested.push(path);
  });
  await page.addInitScript(() => {
    const fetchOriginal = window.fetch;
    window.fetch = (...args) => {
      if (String(args[0]).includes('/lines')) {
        const state = window as Window & { lineFetchFrames?: number[] };
        (state.lineFetchFrames ??= []).push(window.__atlas?.renderedFrames ?? 0);
      }
      return fetchOriginal(...args);
    };
  });

  await page.goto('/?release=mock-0.1&benchmark');
  await expect
    .poll(() => page.evaluate(() => window.__atlas?.ready && window.__atlas.lineIdle))
    .toBe(true);
  expect(requested).toContain(overview);
  expect(requested).not.toContain('lines/rivers.json');
  expect(requested).not.toContain(municipality);
  const fit = await page.evaluate(() => window.__atlas!.view!);
  const zoom = (zoom: number) =>
    page.evaluate((view) => window.__atlas!.setBenchmarkView!(view), { ...fit, zoom });
  await zoom(75);
  await expect.poll(() => requested.includes(municipality)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__atlas?.lineIdle)).toBe(true);
  expect(requested).toContain('lines/rivers.json');
  await zoom(61);
  await expect.poll(() => page.evaluate(() => window.__atlas?.lineIdle)).toBe(true);
  expect(requested.filter((path) => path === overview)).toHaveLength(1);
  await zoom(55);
  await expect.poll(() => requested.filter((path) => path === overview).length).toBe(2);
  for (const path of unknown) expect(requested).not.toContain(path);
  const frames = await page.evaluate(
    () => (window as Window & { lineFetchFrames: number[] }).lineFetchFrames,
  );
  expect(frames.every((frame) => frame > 0)).toBe(true);
});
