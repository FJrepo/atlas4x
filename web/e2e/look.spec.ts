import { setHeaderLanguage } from './masthead';
import { openLayers, openLegendSigns } from './legend';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import type { Metric, MetricData, TileRole } from '../src/app/core/release/release';
import { center, tileKey, WIDTH } from '../src/app/core/grid/grid';
import { DARK_THEME, LIGHT_THEME } from '../src/app/map/map-theme';
import { rgb } from '../src/app/map/palette';
import { foggedFill, preserveMapPixels } from './canvas-pixels';

const releases = new URL('../../data/releases/', import.meta.url);
const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, releases), 'utf8'));
const aliases = new URL('aliases.json', releases);
const at = existsSync(aliases) ? read<Record<string, string>>('aliases.json')['at'] : undefined;
const hasAustria = !!at && existsSync(new URL(`${at}/explorer/municipality/units.json`, releases));
const screenshotDir = process.env['ATLAS_L_SCREEN_DIR'];
const CITIES = {
  Wien: 'AT:gem:2026:90001',
  Graz: 'AT:gem:2026:60101',
  Hallstatt: 'AT:gem:2026:40709',
};

async function ready(page: Page, query: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/?${query}`);
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
}

async function settled(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const atlas = window.__atlas;
          return !!atlas && atlas.renderedFrames > 0 && atlas.lineIdle && atlas.labelIdle;
        }),
      {
        timeout: 20_000,
      },
    )
    .toBe(true);
}

test(
  'a selected municipality has a cased outer stroke in both themes and no inner strokes',
  { tag: '@swiftshader' },
  async ({ page }) => {
    test.skip(!hasAustria, 'Requires the published Austria release');
    await preserveMapPixels(page);
    await ready(
      page,
      `release=at&lens=terrain&wonders=0&benchmark&place=${encodeURIComponent(CITIES.Wien)}`,
    );
    await expect
      .poll(() => page.evaluate(() => window.__atlas!.explorerTiles.length))
      .toBeGreaterThan(1);
    const { q, r } = read<{ q: number[]; r: number[] }>(`${at}/tiles/index.json`);
    const { members, selected } = await page.evaluate(() => ({
      members: window.__atlas!.explorerTiles,
      selected: window.__atlas!.selected,
    }));
    const keys = new Set(members.map((tile) => tileKey(q[tile], r[tile])));
    const edges = members.filter(
      (tile) => ![q[tile], q[tile] + 1].some((column) => tileKey(column, r[tile]) === selected),
    );
    const internal = edges.find((tile) => keys.has(tileKey(q[tile] + 1, r[tile])))!;
    const external = edges
      .filter((tile) => !keys.has(tileKey(q[tile] + 1, r[tile])))
      .sort((a, b) => q[b] + r[b] / 2 - q[a] - r[a] / 2)[0];
    for (const [theme, zoom, tile] of [
      [DARK_THEME, 42, external],
      [DARK_THEME, 42, internal],
      [LIGHT_THEME, 120, external],
    ] as const) {
      const [x, y] = center(q[tile], r[tile]);
      const frames = await page.evaluate(() => window.__atlas!.renderedFrames);
      // The east edge is vertical. Center it in the map so the color run can be sampled horizontally.
      await page.evaluate((view) => window.__atlas!.setBenchmarkView!(view), {
        x: x + WIDTH / 2,
        y,
        zoom,
      });
      await expect
        .poll(() => page.evaluate(() => window.__atlas!.renderedFrames))
        .toBeGreaterThan(frames);
      await settled(page);
      const rows = await page
        .locator('.map-canvas canvas')
        .evaluate((source: HTMLCanvasElement, zoom) => {
          const canvas = document.createElement('canvas');
          const width = 11;
          // Sample enough of the straight edge to see past label text at close zoom.
          const height = Math.floor(zoom / 3);
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext('2d')!;
          context.drawImage(
            source,
            Math.floor((source.width - width) / 2),
            Math.floor((source.height - height) / 2),
            width,
            height,
            0,
            0,
            width,
            height,
          );
          const { data } = context.getImageData(0, 0, width, height);
          return Array.from({ length: height }, (_, row) =>
            Array.from({ length: width }, (_, column) => {
              const offset = 4 * (row * width + column);
              return Array.from(data.slice(offset, offset + 3)).join(',');
            }),
          );
        }, zoom);
      const core = rgb(theme.selection).join(',');
      const casing = rgb(theme.selectionCasing).join(',');
      if (tile === internal) {
        expect(rows.flat()).not.toContain(core);
      } else {
        const coreWidths = rows.map((row) => row.filter((color) => color === core).length);
        expect(Math.max(...coreWidths)).toBeGreaterThanOrEqual(2);
        expect(Math.max(...coreWidths)).toBeLessThanOrEqual(3);
        expect(rows.some((row) => row.includes(core) && row.includes(casing))).toBe(true);
      }
      if (tile === internal)
        await page.getByRole('button', { name: 'Light map', exact: true }).click();
    }
  },
);

test('transport swatches follow the visible route layers and the corridors toggle', async ({
  page,
}) => {
  test.skip(!hasAustria, 'Requires the published Austria release');
  await page.setViewportSize({ width: 1600, height: 1000 });
  await ready(page, 'release=at&lens=terrain&benchmark');
  await settled(page);
  const sheet = await openLegendSigns(page);
  const highway = sheet.getByText('Motorway / expressway', { exact: true });
  const road = sheet.getByText('Primary road', { exact: true });
  const rail = sheet.getByText('Railway', { exact: true });
  const roadCorridor = sheet.getByText('Road corridor', { exact: true });
  const symbol = (label: typeof road) => label.locator('..').locator('.route-symbol');
  await expect(highway).toBeVisible();
  await expect(symbol(highway)).toHaveCSS('--route-color', '#f3bd6d');
  await expect(symbol(highway)).toHaveCSS('--route-casing', '#634322');
  await expect(road).toHaveCount(0);
  await expect(rail).toHaveCount(0);
  const overview = await page.evaluate(() => window.__atlas!.view!);
  const closeSigns = async () => {
    await page.locator('.legend-signs-trigger').click();
    await expect(sheet).toBeHidden();
  };
  await closeSigns();
  await page.evaluate(() =>
    window.__atlas!.setBenchmarkView!({ x: 4734080, y: 2677070, zoom: 120 }),
  );
  await settled(page);
  await openLegendSigns(page);
  await expect(highway).toBeVisible();
  await expect(road).toBeVisible();
  await expect(rail).toBeVisible();
  await expect(symbol(road)).toHaveCSS('--route-color', '#e6c477');
  await expect(symbol(rail)).toHaveCSS('--route-color', '#4c606d');
  await expect(roadCorridor).toHaveCount(0);
  await closeSigns();
  const corridors = (await openLayers(page)).getByRole('checkbox', {
    name: 'Tile crossings (corridors)',
  });
  await corridors.check();
  await page.locator('.layers-trigger').click();
  await expect(page.locator('#mobile-layers')).toBeHidden();
  await openLegendSigns(page);
  await expect(roadCorridor).toBeVisible();
  await expect(symbol(sheet.getByText('Rail corridor', { exact: true }))).toHaveClass(/dashed/);
  await expect(symbol(sheet.getByText('Tunnel', { exact: true }))).toHaveClass(/dotted/);
  await page.evaluate((view) => window.__atlas!.setBenchmarkView!(view), overview);
  await settled(page);
  await expect(sheet).toBeVisible();
  await expect(highway).toBeVisible();
  await expect(road).toHaveCount(0);
  await expect(rail).toHaveCount(0);
  await expect(roadCorridor).toBeVisible();
});

test('close Population reveals terrain and enlarges Hallstatt without changing its swatches', async ({
  page,
}) => {
  test.skip(!hasAustria, 'Requires the published Austria release');
  await page.setViewportSize({ width: 1600, height: 1000 });
  await ready(page, 'release=at&lens=population&benchmark');
  const swatches = page.getByRole('region', { name: 'Map legend' }).locator('.ramp li');
  const colors = () =>
    swatches.evaluateAll((items) => items.map((item) => getComputedStyle(item).backgroundColor));
  await expect(swatches.last()).toBeVisible();
  const expectedColors = await colors();
  expect(expectedColors.at(-1)).toBe('rgb(253, 231, 37)');
  if (expectedColors.length === 8) {
    await expect(swatches.last()).toContainText(/120[,.]000/u);
    await expect(page.locator('.ramp-marks span').last()).toHaveText(/^\s*≥ 120[,.]000\s*$/u);
  }
  const viewHallstatt = async (zoom: number) => {
    await page.evaluate(
      (zoom) => window.__atlas!.setBenchmarkView!({ x: 4595479, y: 2722961, zoom }),
      zoom,
    );
    await settled(page);
    await expect
      .poll(() => page.evaluate(() => window.__atlas!.visibleLabels.includes('Hallstatt')))
      .toBe(true);
    return page.evaluate(() => {
      const { text, dot } = window.__atlas!.visiblePlaceTargets.find(
        ({ name }) => name === 'Hallstatt',
      )!;
      return {
        height: text.bottom - text.top,
        radius: dot.radius,
        art: window.__atlas!.terrainArtVisible,
      };
    });
  };
  const regional = await viewHallstatt(82);
  const close = await viewHallstatt(150);
  expect(regional.art).toBe(false);
  expect(close.art).toBe(true);
  expect(close.height).toBeGreaterThan(regional.height);
  expect(close.radius).toBeGreaterThan(2.8);
  expect(await colors()).toEqual(expectedColors);
});

test('the 390 px Austria overview leaves breathing room between competing place names', async ({
  page,
}) => {
  test.skip(!hasAustria, 'Requires the published Austria release');
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page, 'release=at&lens=terrain');
  await settled(page);
  await expect.poll(() => page.evaluate(() => window.__atlas!.landmarkAtlases.length)).toBe(1);

  const targets = await page.evaluate(() => [...window.__atlas!.visiblePlaceTargets]);
  for (const [first, later] of [
    ['Bregenz', 'Feldkirch'],
    ['Klagenfurt am Wörthersee', 'Wolfsberg'],
  ]) {
    const a = targets.find(({ name }) => name === first)?.text;
    const b = targets.find(({ name }) => name === later)?.text;
    expect(a, first).toBeDefined();
    expect(b, later).toBeDefined();
    if (a && b) {
      expect(
        Math.max(a.left - b.right, b.left - a.right, a.top - b.bottom, b.top - a.bottom),
      ).toBeGreaterThanOrEqual(11); // Sprite pixel snapping may consume one pixel of the 12 px gap.
    }
  }
});

test.describe('night atlas theme', () => {
  test.use({ colorScheme: 'dark' });

  test('opens dark, toggles to light and remembers the choice', async ({ page }) => {
    await ready(page, 'release=mock-0.1');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await page.evaluate(() => window.__atlas?.theme)).toBe('dark');

    // Fogged tiles use the night transform; value colours stay the CLI's.
    const tiles = read<{ q: number[]; r: number[]; role: (TileRole | null)[] }>(
      'mock-0.1/tiles/index.json',
    );
    const fogTile = tiles.role.indexOf('fog');
    const terrain = read<MetricData>('mock-0.1/tiles/terrain.class.json').values[fogTile];
    const scale = read<Metric[]>('mock-0.1/metrics.json').find(
      ({ id }) => id === 'terrain.class',
    )!.scale;
    if (scale.type !== 'categorical') throw new Error('Expected categorical terrain');
    const color = scale.categories.find(({ code }) => code === terrain)!.color;
    await expect
      .poll(() => page.evaluate((index) => window.__atlas?.debugFill(index), fogTile))
      .toBe(foggedFill(tiles, fogTile, color, DARK_THEME));

    const toggle = page.getByRole('button', { name: 'Light map' });
    await expect(toggle).toHaveAttribute('title', 'Light map');
    await toggle.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.getByRole('button', { name: 'Night atlas' })).toHaveAttribute(
      'title',
      'Night atlas',
    );
    await page.reload();
    await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test(
    'top bar: data vintage, help with shortcuts, share link',
    { tag: '@smoke' },
    async ({ page, context }) => {
      await page.setViewportSize({ width: 1600, height: 900 });
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await ready(page, 'release=mock-0.1&campaign=private#incoming');
      await page.getByRole('button', { name: 'Data & edition' }).click();
      const details = page.locator('#vintage-details:popover-open');
      await expect(
        details.getByRole('heading', { name: /Data vintage \d{4}(–\d{4})?/ }),
      ).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(details).toHaveCount(0);

      const map = page.getByRole('region', { name: 'Map', exact: true });
      await map.press('?');
      const help = page.getByRole('dialog', { name: 'Help' });
      await expect(help).toBeVisible();
      await expect(help.locator('.help-pitch')).toHaveText(
        'Austria in 5 km map tiles, built from real public data and presented in a game style.',
      );
      await expect(help.locator('dt')).toHaveText([
        'Map tile',
        'Map view',
        'Yields and yield pips',
        '≈ Modelled value',
        'n/r Not reported',
        '— Missing value',
      ]);
      await expect(help.getByText(/address on the grid/)).toBeVisible();
      await expect(help.getByText('Search places', { exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(help).toBeHidden();
      const shortcuts = page.getByRole('button', { name: 'Open keyboard shortcut help' });
      await expect(shortcuts).toHaveAttribute('title', 'Open keyboard shortcut help');
      await shortcuts.click();
      await expect(help).toBeVisible();
      await page.keyboard.press('Escape');

      await map.press('/');
      await expect(page.getByRole('combobox', { name: 'Search places' })).toBeFocused();

      await page.evaluate(() => navigator.clipboard.writeText(''));
      await page.getByRole('button', { name: 'Share' }).click();
      await expect(page.locator('.share-toast')).toHaveText(/copied/i);
      const shared = new URL(await page.evaluate(() => navigator.clipboard.readText()));
      const expected = new URL(page.url());
      expected.searchParams.delete('campaign');
      expected.hash = '';
      expected.searchParams.set('lang', 'en');
      shared.searchParams.sort();
      expected.searchParams.sort();
      expect(shared.href).toBe(expected.href);
      expect(shared.searchParams.get('view')).toBeTruthy();
    },
  );
});

test.describe('Austria look', () => {
  test.skip(!hasAustria, 'The published Austria release is optional');
  test.use({ colorScheme: 'dark' });

  test('terrain art, state borders and town banners', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    const columns: string[] = [];
    page.on('request', (request) => {
      const metric = new URL(request.url()).pathname.match(/\/tiles\/(.+\..+)\.json$/)?.[1];
      if (metric) columns.push(metric);
    });
    await ready(page, 'release=at&lang=en');
    await settled(page);
    expect(await page.evaluate(() => window.__atlas!.terrainArtVisible)).toBe(false);
    await expect
      .poll(() => page.evaluate(() => window.__atlas!.visibleBanners))
      .toEqual(expect.arrayContaining(['Wien', 'Graz', 'Linz', 'Innsbruck']));
    // No art data at startup.
    expect(columns).not.toContain('forest.share');

    const states = (await openLayers(page)).getByRole('checkbox', { name: 'State borders' });
    await states.check();
    await expect.poll(() => page.evaluate(() => window.__atlas!.stateBordersVisible)).toBe(true);
    await page.keyboard.press('Escape');
    const sheet = await openLegendSigns(page);
    await sheet.locator('.state-legend summary').click();
    await expect(sheet.locator('.state-legend li:visible')).toHaveText([
      'Burgenland',
      'Carinthia',
      'Lower Austria',
      'Salzburg',
      'Styria',
      'Tyrol',
      'Upper Austria',
      'Vienna',
      'Vorarlberg',
    ]);
    await page.keyboard.press('Escape');
    await openLayers(page);
    await states.uncheck();
    await expect.poll(() => page.evaluate(() => window.__atlas!.stateBordersVisible)).toBe(false);

    await ready(page, 'release=at&view=4425000,2686000,60');
    await expect.poll(() => page.evaluate(() => window.__atlas!.terrainArtVisible)).toBe(true);
    await expect.poll(() => columns).toContain('forest.share');
    await settled(page);
    await expect
      .poll(() => page.evaluate(() => window.__atlas!.visibleBanners))
      .toContain('Innsbruck');
    await page.getByRole('button', { name: 'Population', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__atlas!.terrainArtVisible)).toBe(false);
  });

  test('City View profile: tabs, national ranks, standouts and lineage', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await ready(page, `release=at&city=${encodeURIComponent(CITIES.Graz)}`);
    const city = page.getByRole('complementary', { name: 'Municipality profile' });
    await expect(city.getByRole('heading', { name: 'Graz', exact: true })).toBeVisible();
    await expect(city.locator('.city-badge .badge-value')).toHaveText('307K');
    await expect(city.locator('.national-ranks tr')).toHaveCount(4);
    await expect(city.locator('.national-ranks tr').first()).toContainText('#2');
    await expect(city.getByRole('region', { name: 'GDP' })).toContainText('per person');
    const tabs = city.getByRole('tab');
    await expect(tabs).toHaveText([
      'Overview',
      'Population',
      'Economy',
      'Climate & nature',
      'Culture & tourism',
      'Advisors',
      'Sources',
    ]);

    await tabs.first().focus();
    await page.keyboard.press('ArrowRight');
    await expect(city.getByRole('tab', { name: 'Population' })).toBeFocused();
    await expect(city.getByRole('tab', { name: 'Population' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const attainment = city.locator('[data-topic="attainment"]');
    const pictograms = city.locator('.pictogram .figure');
    // Population loads after the tab switches. Wait for the edition's layout before choosing its assertion.
    await expect(attainment.or(pictograms).first()).toBeAttached();
    if (await attainment.count()) {
      await expect(attainment.locator('.iso-figure')).toHaveCount(10);
    } else {
      await expect(pictograms).toHaveCount(20);
    }
    await expect(city.locator('[data-compare="education.tertiary"]')).toContainText('Austria');

    await page.keyboard.press('End');
    await expect(city.getByRole('tab', { name: 'Sources' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(city.locator('.city-source-group').first()).toContainText('Statistics Austria');
    await expect(city.locator('.observations')).not.toHaveAttribute('open', '');

    await city.getByRole('tab', { name: 'Economy' }).click();
    await expect(city.locator('.pictogram-block .figure-scale')).toContainText(
      'Each figure ≈ 20,000 people',
    );
    await city.getByRole('button', { name: 'Sources for Workers per resident' }).click();
    await expect(city.getByRole('tab', { name: 'Sources' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(city.locator('[data-source="statat-aest-municipal"]')).toBeFocused();

    await city.getByRole('tab', { name: 'Culture & tourism' }).click();
    await expect(city).toContainText('Eggenberg');
  });
});

test.describe('L screenshots', () => {
  test.skip(
    !hasAustria || !screenshotDir,
    'Set ATLAS_L_SCREEN_DIR with the Austria release installed',
  );
  for (const scheme of ['dark', 'light'] as const) {
    for (const [width, height] of [
      [1600, 1000],
      [390, 844],
    ]) {
      for (const language of ['en', 'de'] as const) {
        test(`${scheme} · ${language} · ${width}×${height}`, async ({ page }) => {
          test.setTimeout(240_000);
          mkdirSync(screenshotDir!, { recursive: true });
          await page.emulateMedia({ colorScheme: scheme });
          // The first visit always opens the night atlas; the light screenshots use the stored toggle choice.
          await page.addInitScript((theme) => localStorage.setItem('atlas4x.theme', theme), scheme);
          await page.setViewportSize({ width, height });
          const german = language === 'de';
          const save = async (view: string) => {
            await settled(page);
            await page.screenshot({
              path: join(screenshotDir!, `${scheme}-${language}-${width}x${height}-${view}.png`),
              animations: 'disabled',
            });
          };
          const open = async (query: string) => {
            await ready(page, `release=at&${query}`);
            if (german) await setHeaderLanguage(page, 'de');
            await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
          };
          const mobile = width < 640;
          await open('lens=terrain');
          await save('terrain-overview');
          await (
            await openLayers(page)
          )
            .getByRole('checkbox', { name: german ? 'Landesgrenzen' : 'State borders' })
            .check();
          await page.keyboard.press('Escape');
          await expect
            .poll(() => page.evaluate(() => window.__atlas?.stateBordersVisible))
            .toBe(true);
          await save('state-borders');
          await open(`view=4425000,2686000,${mobile ? 44 : 60}`);
          await save('terrain-tyrol');
          await open(`view=4410000,2672000,${mobile ? 110 : 140}`);
          await save('terrain-tyrol-close');
          await open(`view=4790000,2805000,${mobile ? 44 : 62}`);
          await save('terrain-vienna');
          for (const [name, id] of Object.entries(CITIES)) {
            await open(`city=${encodeURIComponent(id)}`);
            const city = page.getByRole('complementary', {
              name: german ? 'Gemeindeprofil' : 'Municipality profile',
            });
            await expect(city.getByRole('heading', { name, exact: true })).toBeVisible();
            await save(`city-${name.toLowerCase()}`);
            if (name === 'Graz' && !mobile) {
              for (const tab of german
                ? ['Bevölkerung', 'Wirtschaft', 'Klima & Natur', 'Kultur & Tourismus']
                : ['Population', 'Economy', 'Climate & nature', 'Culture & tourism']) {
                await city.getByRole('tab', { name: tab }).click();
                await save(`city-graz-${tab.toLowerCase()}`);
              }
            }
          }
        });
      }
    }
  }
});

for (const language of ['de', 'en'] as const) {
  test(`Vienna's national rank table fits the phone drawer · ${language}`, async ({ page }) => {
    test.skip(!hasAustria, 'Requires the installed Austria release');
    await page.setViewportSize({ width: 390, height: 844 });
    await ready(page, `release=at&lang=${language}&city=AT%3Agem%3A2026%3A90001`);
    const section = page.locator('.national-ranks');
    const table = section.getByRole('table');
    await expect(table.getByRole('rowheader')).toHaveText(
      language === 'de'
        ? ['Bevölkerung', 'BIP', 'BIP je Kopf', 'Anteil mit tertiärem Abschluss']
        : ['Population', 'GDP', 'GDP per person', 'Share with a tertiary degree'],
    );
    await expect(table.getByRole('cell').locator('strong')).toHaveText(['1', '1', '261', '36']);
    await expect(table.locator('.top-three')).toHaveText(['1', '1']);
    const count =
      language === 'de' ? '2.092 Gemeinden mit Daten' : '2,092 municipalities with data';
    await expect(table).toHaveAccessibleDescription(count);
    await expect(section.getByText(count, { exact: true })).toHaveCount(1);
    await section.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expect(section).toBeInViewport({ ratio: 1 });
    const drawer = page.locator('app-city-panel');
    const panel = (await drawer.boundingBox())!;
    const bounds = (await table.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(panel.x);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(panel.x + panel.width);
  });
}
