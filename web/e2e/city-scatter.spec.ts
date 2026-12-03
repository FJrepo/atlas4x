import { setHeaderLanguage } from './masthead';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import { center, tileKey, WIDTH } from '../src/app/core/grid/grid';
import { legendDisclosure } from './legend';

const roots = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', roots);
const at = existsSync(aliases)
  ? (JSON.parse(readFileSync(aliases, 'utf8')).at as string | undefined)
  : undefined;
const hasAustria = !!at && existsSync(new URL(`${at}/explorer/municipality/units.json`, roots));
const hasOfficialStatus =
  hasAustria &&
  (
    JSON.parse(readFileSync(new URL(`${at}/admin/units.json`, roots), 'utf8')) as {
      status?: string;
    }[]
  ).some(({ status }) => !!status);
const graz = 'AT:gem:2026:60101';
const hallstatt = 'AT:gem:2026:40709';
const screenshotDir = process.env['ATLAS_A2_SCREEN_DIR'];
const cpuRate = Number(process.env['ATLAS_SCATTER_CPU_RATE'] ?? 1);

test.beforeEach(async ({ page }) => {
  if (cpuRate === 1) return;
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
});

interface Units {
  id: string[];
  name: string[];
  tiles: number[][];
  labelTile: number[];
}
interface Tiles {
  q: number[];
  r: number[];
}

async function get<T>(page: Page, release: string, path: string): Promise<T> {
  const response = await page.request.get(`/releases/${encodeURIComponent(release)}/${path}`);
  expect(response.ok(), path).toBe(true);
  return response.json();
}

async function go(page: Page, release: string, query = '') {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/?release=${encodeURIComponent(release)}${query}`);
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
}

function city(page: Page, german = false) {
  return page.getByRole('complementary', {
    name: german ? 'Gemeindeprofil' : 'Municipality profile',
  });
}

async function checkSelection(page: Page, units: Units, tiles: Tiles, id: string) {
  const index = units.id.indexOf(id);
  expect(index).toBeGreaterThanOrEqual(0);
  await expect(
    city(page).getByRole('heading', { name: units.name[index], exact: true }),
  ).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('city')).toBe(id);
  const anchor = units.labelTile[index];
  await expect
    .poll(() =>
      page.evaluate(() => ({
        selected: window.__atlas?.selected,
        tiles: window.__atlas?.explorerTiles,
      })),
    )
    .toEqual({ selected: tileKey(tiles.q[anchor], tiles.r[anchor]), tiles: units.tiles[index] });
}

async function openScatter(page: Page, german = false) {
  await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Explorer', exact: true });
  const phone = (page.viewportSize()?.width ?? Infinity) <= 640;
  const name = german ? (phone ? 'Diagramm' : 'Streudiagramm') : phone ? 'Plot' : 'Scatter plot';
  await panel.getByRole('button', { name, exact: true }).click();
  const canvas = panel.locator('.chart canvas').first();
  await expect(canvas).toBeVisible();
  return { panel, canvas };
}

async function brush(page: Page, x0: number, y0: number, x1: number, y1: number, german = false) {
  const plot = page.locator('.chart');

  await page
    .getByRole('button', { name: german ? 'Bereich markieren' : 'Select area', exact: true })
    .click();
  const target = page.locator('.brush-target');
  await expect(target).toBeVisible();
  const box = (await plot.boundingBox())!;
  const area = (await target.boundingBox())!;
  const x = (fraction: number) =>
    Math.max(area.x + 1, Math.min(area.x + area.width - 1, box.x + fraction * box.width));
  const y = (fraction: number) =>
    Math.max(area.y + 1, Math.min(area.y + area.height - 1, box.y + fraction * box.height));
  await page.mouse.move(x(x0), y(y0));
  await page.mouse.down();
  await page.mouse.move(x(x1), y(y1), { steps: 8 });
  await page.mouse.up();
  await expect(
    page.getByRole('button', {
      name: german ? 'Markierung löschen' : 'Clear selection',
      exact: true,
    }),
  ).toBeVisible();
}

test('City View opens from the labelled map hex, search, Explorer and deep links', async ({
  page,
}) => {
  test.skip(!hasAustria, 'The published Austria release is optional');
  await page.setViewportSize({ width: 1600, height: 1000 });
  const [units, tiles] = await Promise.all([
    get<Units>(page, at!, 'explorer/municipality/units.json'),
    get<Tiles>(page, at!, 'tiles/index.json'),
  ]);
  const anchor = units.labelTile[units.id.indexOf(graz)];
  const [x, y] = center(tiles.q[anchor], tiles.r[anchor]);
  await go(page, 'at', `&view=${x},${y},32`);
  await expect.poll(() => page.evaluate(() => window.__atlas?.visibleLabels)).toContain('Graz');
  const map = page.getByRole('region', { name: 'Map', exact: true });
  const box = (await map.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await checkSelection(page, units, tiles, graz);
  await expect(city(page).locator('.hierarchy')).toContainText('Steiermark');
  await expect(city(page).locator('.district-chip dt')).toHaveText('District');
  await expect(city(page).locator('.district-chip dd')).toHaveText('Graz (Stadt)');
  await expect(city(page).getByRole('region', { name: 'Population', exact: true })).toContainText(
    '2 / 2,092',
  );
  const output = process.env['ATLAS_W2_SCREEN_DIR'];
  if (output) {
    await expect.poll(() => page.evaluate(() => window.__atlas?.labelIdle)).toBe(true);
    await page.screenshot({ path: join(output, 'at-city-graz.png') });
  }
  const pop = city(page).getByRole('region', { name: 'Population', exact: true });
  await pop.getByText('Sources', { exact: true }).click();
  await pop.getByRole('link').first().click();
  await expect(page.getByRole('dialog', { name: 'About & sources' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pop.getByRole('link').first()).toBeFocused();

  const search = page.getByRole('combobox', { name: 'Search places' });
  await search.fill('Graz');
  await page.getByRole('option', { name: /^Graz · Municipality/ }).click();
  await checkSelection(page, units, tiles, graz);
  await expect(city(page)).toBeFocused();
  await search.fill('Hallstatt');
  await page.getByRole('option', { name: /^Hallstatt · Municipality/ }).click();
  await checkSelection(page, units, tiles, hallstatt);

  await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Filter by name' }).fill('Graz');
  await page.getByRole('gridcell', { name: 'Graz', exact: true }).click();
  await checkSelection(page, units, tiles, graz);

  await go(page, 'at', `&city=${encodeURIComponent(hallstatt)}`);
  await checkSelection(page, units, tiles, hallstatt);
  await city(page).getByRole('tab', { name: 'Climate & nature' }).click();
  await expect(city(page).getByRole('region', { name: 'Terrain by tile' })).toBeVisible();
  await city(page).getByText('Municipality tiles (7)', { exact: true }).click();
  await expect(city(page).locator('.tile-list button')).toHaveCount(7);
  await page.getByRole('button', { name: 'Cities', exact: true }).click();
  const index = page.getByRole('dialog', { name: 'Cities' });
  await index.getByRole('searchbox').fill('Hallstatt');
  await expect(index.getByRole('combobox')).toHaveValue('all');
  await index.getByRole('button', { name: /^Hallstatt / }).click();
  await checkSelection(page, units, tiles, hallstatt);
  await page.getByRole('button', { name: 'Cities', exact: true }).click();
  await index.getByRole('searchbox').fill('Graz');
  await index.getByRole('button', { name: /^Graz / }).click();
  await checkSelection(page, units, tiles, graz);
});

test('Cities filters official municipal status and published population', async ({ page }) => {
  test.skip(!hasOfficialStatus, 'Requires the installed Austria release with municipal status');
  await go(page, 'at', `&city=${encodeURIComponent(graz)}`);
  await expect(city(page).locator('.hierarchy')).toContainText('Statutory city');
  await page.getByRole('button', { name: 'Deutsch' }).click();
  await expect(city(page, true).locator('.hierarchy')).toContainText('Statutarstadt');

  const output = process.env['ATLAS_TOWN_SCREEN_DIR'];
  if (output) await page.screenshot({ path: join(output, 'city-graz-de.png') });

  await page.getByRole('button', { name: 'Städte', exact: true }).click();
  const index = page.getByRole('dialog', { name: 'Städte' });
  const filter = index.getByRole('combobox', { name: 'Gemeinden filtern' });
  const search = index.getByRole('searchbox');
  await expect(filter).toHaveValue('cities');
  await expect(index.getByRole('status')).toContainText('205');
  if (output) await page.screenshot({ path: join(output, 'cities-de.png') });

  await search.fill('Rattenberg');
  await index.getByRole('button', { name: /^Rattenberg / }).click();
  await expect(city(page, true).locator('.hierarchy')).toContainText('Stadtgemeinde');

  await page.getByRole('button', { name: 'Städte', exact: true }).click();
  await filter.selectOption('markets');
  await expect(index.getByRole('status')).toContainText('770');
  await search.fill('Hallstatt');
  await index.getByRole('button', { name: /^Hallstatt / }).click();
  await expect(city(page, true).locator('.hierarchy')).toContainText('Marktgemeinde');
  if (output) await page.screenshot({ path: join(output, 'city-hallstatt-de.png') });

  await page.getByRole('button', { name: 'Städte', exact: true }).click();
  await filter.selectOption('population');
  await search.fill('Wals-Siezenheim');
  await index.getByRole('button', { name: /^Wals-Siezenheim / }).click();
  await expect(city(page, true).getByRole('heading', { name: 'Wals-Siezenheim' })).toBeVisible();
  await expect(city(page, true).locator('.hierarchy')).not.toContainText('Gemeinde');
});

test('Cities retains the population and district leader rule for earlier releases', async ({
  page,
}) => {
  const legacy = 'at-2026.11+rules-0.4.0';
  test.skip(!existsSync(new URL(`${legacy}/admin/units.json`, roots)), 'Requires Austria 2026.11');
  await go(page, legacy, `&city=${encodeURIComponent(graz)}`);
  await expect(city(page).locator('.hierarchy')).not.toContainText('Statutory city');
  await page.getByRole('button', { name: 'Cities', exact: true }).click();
  const index = page.getByRole('dialog', { name: 'Cities' });
  await expect(index.getByRole('combobox')).toHaveValue('districtLeaders');
  await expect(index.getByRole('option', { name: /district leader/ })).toHaveCount(1);
  await index.getByRole('searchbox').fill('Hallstatt');
  await index.getByRole('button', { name: /^Hallstatt / }).click();
  await expect(city(page).getByRole('heading', { name: 'Hallstatt', exact: true })).toBeVisible();
});

test('the tile inspector shows the official municipal status in its header', async ({ page }) => {
  test.skip(!hasOfficialStatus, 'Requires the installed Austria release with municipal status');
  await go(page, 'at', '&tile=638_618');
  const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
  await expect(inspector.getByRole('heading', { name: 'Graz', exact: true })).toBeVisible();
  await expect(inspector.locator('.tile-admin-status')).toHaveText('Statutory city');
  await page.getByRole('button', { name: 'Deutsch' }).click();
  const german = page.getByRole('complementary', { name: 'Felddetails' });
  await expect(german.locator('.tile-admin-status')).toHaveText('Statutarstadt');
  const output = process.env['ATLAS_TOWN_SCREEN_DIR'];
  if (output) await page.screenshot({ path: join(output, 'inspector-graz-de.png') });

  await go(page, 'at', '&tile=562_620');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(inspector.getByRole('heading', { name: 'Gramais', exact: true })).toBeVisible();
  await expect(inspector.locator('.tile-admin-status')).toHaveText('Municipality');
});

for (const release of ['mock-0.1', 'at']) {
  test(
    `scatter selects a municipality and brushes the table on ${release}`,
    { tag: release === 'at' ? [] : '@swiftshader' },
    async ({ page }) => {
      // Find a rendered point using the light theme's uniform colour and size.
      await page.addInitScript(() => localStorage.setItem('atlas4x.theme', 'light'));
      const real = release === 'at';
      test.skip(real && !hasAustria, 'The published Austria release is optional');
      const directory = real ? at! : release;
      const [units, tiles] = await Promise.all([
        get<Units>(page, directory, 'explorer/municipality/units.json'),
        get<Tiles>(page, directory, 'tiles/index.json'),
      ]);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await go(page, release);
      const { panel, canvas } = await openScatter(page);
      const note = panel.locator('#scatter-note');
      await expect(note).toContainText(
        real ? '2,092 plotted · Not plotted (missing value): 157' : '3 plotted',
      );
      await panel.getByRole('combobox', { name: 'Colour by' }).selectOption('none');
      await panel.getByRole('checkbox', { name: 'Size by population' }).uncheck();
      await panel.getByRole('combobox', { name: 'Y axis' }).selectOption('area.km2');
      await panel.getByRole('checkbox', { name: 'Logarithmic X axis' }).check();
      await panel.getByRole('checkbox', { name: 'Logarithmic Y axis' }).check();
      await expect(note).toContainText(real ? '2,092 plotted' : '3 plotted');

      // Sample the rightmost coloured point on the rendered canvas, away from the dense cluster.
      const target = await canvas.evaluate((element: HTMLCanvasElement) => {
        const { width, height } = element;
        const pixels = element.getContext('2d')!.getImageData(0, 0, width, height).data;
        const isPoint = (i: number) =>
          pixels[i] < 65 &&
          pixels[i + 1] > 105 &&
          pixels[i + 1] < 135 &&
          pixels[i + 2] > 75 &&
          pixels[i + 2] < 103 &&
          pixels[i + 3] > 125;
        for (let x = width - 1; x >= 0; x--) {
          for (let y = 0; y < height; y++) {
            const i = 4 * (y * width + x);
            if (x >= 3 && isPoint(i) && isPoint(i - 12)) {
              return { x: (x - 2) / width, y: y / height };
            }
          }
        }
        return null;
      });
      expect(target).not.toBeNull();
      const plot = (await canvas.boundingBox())!;
      const point = { x: plot.x + target!.x * plot.width, y: plot.y + target!.y * plot.height };
      await page.mouse.move(point.x, point.y);
      const tooltip = panel.locator('.scatter-tooltip');
      await expect(tooltip).toContainText('Population (people)');
      await expect(tooltip).toContainText(/Colour by\s+None/);
      await expect(tooltip).toContainText(/\sPopulation\s+[\d,]+/);
      await page.mouse.click(point.x, point.y);
      const grid = panel.getByRole('grid');
      const active = grid.getByRole('row', { selected: true });
      await expect(active).toBeVisible();
      await expect(panel.locator('.pinned-row')).toHaveCount(0);
      await checkSelection(page, units, tiles, (await active.getAttribute('data-unit'))!);

      await brush(page, target!.x - 0.035, target!.y - 0.045, target!.x + 0.035, target!.y + 0.045);
      const before = units.id.length + 1;
      const count = async () => Number(await grid.getAttribute('aria-rowcount'));
      // The brushed selection still counts the selected point.
      await expect.poll(count).toBeLessThan(before);
      const total = new Intl.NumberFormat('en').format(units.id.length);
      const selected = new Intl.NumberFormat('en').format((await count()) - 1);
      await expect(panel.locator('.result')).toHaveText(
        `${total} Municipalities · ${selected} selected`,
      );
      await expect(note).toContainText(`· ${selected} selected`);
      await expect(panel.locator('.brush-filter')).toHaveText('Chart selection · ×');
      await expect(active).toBeVisible();
      if (!real) {
        await expect(note).toContainText('1 selected');
        const filtered = await count();
        const activeId = await active.getAttribute('data-unit');
        async function waitForHighlight(rgb: [number, number, number]) {
          // Wait in the page for the chart to paint the exact, opaque selection colour.
          const handle = await page.waitForFunction(
            ([r, g, b]) => {
              const element = document.querySelector<HTMLCanvasElement>('.chart canvas');
              if (!element?.width || !element.height) return null;
              const { width, height } = element;
              const { data } = element.getContext('2d')!.getImageData(0, 0, width, height);
              for (let i = 0; i < data.length; i += 4) {
                if (
                  data[i] === r &&
                  data[i + 1] === g &&
                  data[i + 2] === b &&
                  data[i + 3] === 255
                ) {
                  const pixel = i / 4;
                  const box = element.getBoundingClientRect();
                  return {
                    x: box.left + (((pixel % width) + 0.5) / width) * box.width,
                    y: box.top + ((Math.floor(pixel / width) + 0.5) / height) * box.height,
                  };
                }
              }
              return null;
            },
            rgb,
            { polling: 100, timeout: 5_000 },
          );
          const point = await handle.jsonValue();
          await handle.dispose();
          return point!;
        }

        // Hover the selected mark explicitly, independent of where the brush capture ended.
        await page.mouse.move(0, 0);
        const marker = await waitForHighlight([178, 78, 40]);
        await page.mouse.move(marker.x, marker.y);
        await expect(tooltip).toBeVisible();
        await expect(tooltip).toContainText(units.name[units.id.indexOf(activeId!)]);
        await expect(tooltip).toContainText('In selected area');
        await waitForHighlight([178, 78, 40]);
        await page.getByRole('button', { name: 'Night atlas' }).click();
        await waitForHighlight([255, 138, 92]);
        await expect(panel.getByRole('button', { name: 'Clear selection' })).toBeVisible();
        await expect.poll(count).toBe(filtered);
        await page.getByRole('button', { name: 'Deutsch' }).click();
        await expect(panel.getByRole('button', { name: 'Markierung löschen' })).toBeVisible();
        await waitForHighlight([255, 138, 92]);
        await expect.poll(count).toBe(filtered);
        await expect(active).toHaveAttribute('data-unit', activeId!);
        await page.getByRole('button', { name: 'English' }).click();
      }
      await panel.getByRole('button', { name: 'Clear chart selection from the table' }).click();
      await expect(panel.locator('.brush-filter')).toHaveCount(0);
      await expect.poll(count).toBe(before);
      await grid.focus();
      await grid.press('Home');
      const firstResult = await grid.locator('#explorer-row-0').getAttribute('data-unit');
      expect(firstResult).toBeTruthy();
      await expect(grid.locator('#explorer-row-0')).toHaveClass(/\bcursor\b/);
      await grid.press('Enter');
      await expect(active).toHaveAttribute('data-unit', firstResult!);
      await checkSelection(page, units, tiles, firstResult!);
      expect(errors).toEqual([]);
    },
  );
}

test(
  'scatter colours, map lens, medians and labels follow the visible plot controls',
  { tag: '@swiftshader' },
  async ({ page }) => {
    test.skip(!hasOfficialStatus, 'Requires the installed Austria release with municipal status');
    await page.setViewportSize({ width: 1600, height: 1000 });
    await go(page, 'at');
    const { panel, canvas } = await openScatter(page);
    const colour = panel.getByRole('combobox', { name: 'Colour by' });
    const legend = panel.locator('.scatter-legend');
    await expect(colour).toHaveValue('state');
    await expect(panel.getByRole('checkbox', { name: 'Size by population' })).toBeChecked();
    await expect(legend.getByRole('listitem')).toHaveCount(9);
    const checkAnnotations = async () => {
      await expect(panel.locator('.median-x')).toBeVisible();
      await expect(panel.locator('.median-y')).toBeVisible();
      await expect(panel.locator('.median-caption')).toHaveText('Austrian municipal median');
      await expect(panel.locator('.point-label').filter({ hasText: 'Wien' })).toHaveText('Wien');
      expect(
        await panel.locator('.plot-label').evaluateAll((elements) =>
          elements.some((element, i) => {
            const a = element.getBoundingClientRect();
            return elements.slice(i + 1).some((other) => {
              const b = other.getBoundingClientRect();
              return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
            });
          }),
        ),
      ).toBe(false);
    };
    await checkAnnotations();

    await expect(panel.locator('.point-label').filter({ hasText: 'Linz' })).toHaveText('Linz');
    expect(
      await panel.locator('.plot-label').evaluateAll((nodes) => {
        const box = nodes[0].closest('.chart-frame')!.getBoundingClientRect();
        return nodes.every((node) => {
          const label = node.getBoundingClientRect();
          return (
            label.left >= box.left &&
            label.right <= box.right &&
            label.top >= box.top &&
            label.bottom <= box.bottom
          );
        });
      }),
    ).toBe(true);
    await brush(page, 0.44, 0.11, 0.83, 0.78);
    const stateColours = await legend
      .locator('.swatch')
      .evaluateAll((swatches) =>
        swatches.map((swatch) =>
          getComputedStyle(swatch).backgroundColor.match(/\d+/g)!.map(Number),
        ),
      );
    await expect
      .poll(() =>
        canvas.evaluate((element: HTMLCanvasElement, colours) => {
          const data = element
            .getContext('2d')!
            .getImageData(0, 0, element.width, element.height).data;
          const fullOpacity = new Set<number>();
          for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] === 255)
              fullOpacity.add(data[i] * 65536 + data[i + 1] * 256 + data[i + 2]);
          }
          return colours.filter(([r, g, b]) => fullOpacity.has(r * 65536 + g * 256 + b)).length;
        }, stateColours),
      )
      .toBeGreaterThan(2);
    await panel.getByRole('button', { name: 'Clear selection' }).click();

    await colour.selectOption('status');
    await expect(legend.getByRole('listitem')).toHaveText([
      'Statutory city',
      'Town',
      'Market town',
      'Municipality',
    ]);
    await expect(panel.getByRole('button', { name: 'Colour the map by this' })).toHaveCount(0);
    await colour.selectOption('pop.density');
    await panel.getByRole('button', { name: 'Colour the map by this' }).click();
    await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('density');
    if ((await legendDisclosure(page).getAttribute('aria-expanded')) === 'false') {
      await legendDisclosure(page).click();
    }
    const mapLegend = page.getByRole('region', { name: 'Map legend' });
    const scatterBreaks = (await legend.getByRole('listitem').allTextContents())
      .slice(1)
      .map((label) => label.trim().replace(/^≥ /, '').split('–')[0]);
    await expect(mapLegend.locator('.ramp-marks span')).toHaveText(scatterBreaks);
    const swatchColors = (swatches: Element[]) =>
      swatches.map((swatch) => getComputedStyle(swatch).backgroundColor);
    expect(await legend.locator('.swatch').evaluateAll(swatchColors)).toEqual(
      await mapLegend.locator('.ramp li').evaluateAll(swatchColors),
    );
    await colour.selectOption('area.km2');
    await expect(panel.getByRole('button', { name: 'Colour the map by this' })).toHaveCount(0);
    await colour.selectOption('terrain.dominant');
    await expect(panel.getByRole('button', { name: 'Colour the map by this' })).toBeVisible();
    await colour.selectOption('none');
    await expect(legend).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(panel.getByRole('button', { name: 'Plot options' })).toBeVisible();
    await expect(colour).toBeHidden();
    await panel.getByRole('button', { name: 'Plot options' }).click();
    await colour.selectOption('state');
    await expect(legend.getByRole('listitem')).toHaveCount(9);
    await checkAnnotations();
    await panel.getByRole('button', { name: 'Plot options' }).click();
    await expect(colour).toBeHidden();
    await checkAnnotations();
  },
);

test('City View labels the actual fixture comparison country and coverage in both languages', async ({
  page,
}) => {
  const fixture = existsSync(aliases)
    ? JSON.parse(readFileSync(aliases, 'utf8')).fixture
    : undefined;
  test.skip(!fixture, 'Requires the published cross-border fixture');
  await go(page, 'fixture', '&city=LI%3Agem%3A2026%3A7001');
  const panel = city(page);
  await expect(panel.getByRole('heading', { name: 'Vaduz' })).toBeVisible();
  await panel.getByRole('tab', { name: 'Climate & nature' }).click();
  await expect(panel.locator('[data-compare="elev.mean"] .compare-national')).toHaveText(
    /Liechtenstein .* · 11 municipalities with data/u,
  );
  await page.getByRole('button', { name: 'Deutsch' }).click();
  const german = city(page, true);
  await expect(german.locator('[data-compare="elev.mean"] .compare-national')).toHaveText(
    /Liechtenstein .* · 11 Gemeinden mit Daten/u,
  );
  await german.getByRole('tab', { name: 'Überblick' }).click();
  await expect(german.getByText('Rang in Liechtenstein', { exact: true }).first()).toBeVisible();
  await expect(
    german.getByRole('button', { name: 'Auf der Karte zeigen', exact: true }),
  ).toBeVisible();
});

test(
  'opens mock City View from a deep link and reports an unknown ID',
  { tag: '@smoke' },
  async ({ page }) => {
    const [units, tiles] = await Promise.all([
      get<Units>(page, 'mock-0.1', 'explorer/municipality/units.json'),
      get<Tiles>(page, 'mock-0.1', 'tiles/index.json'),
    ]);
    await go(page, 'mock-0.1', `&city=${encodeURIComponent(units.id[0])}`);
    await checkSelection(page, units, tiles, units.id[0]);
    await go(page, 'mock-0.1', '&city=unknown');
    await expect(city(page).getByRole('status')).toContainText('no municipality profile data');
  },
);

test(
  'opens a mock municipality from keyboard place search',
  { tag: '@smoke' },
  async ({ page }) => {
    await go(page, 'mock-0.1');
    const search = page.getByRole('combobox', { name: 'Search places' });
    await search.fill('Fálkenried');
    await expect(page.getByRole('option', { name: /Falkenried/ })).toBeVisible();
    await search.press('ArrowDown');
    await expect(search).toHaveAttribute('aria-activedescendant', 'place-match-0');
    await search.press('Enter');
    await expect(
      city(page).getByRole('heading', { name: 'Falkenried', exact: true }),
    ).toBeVisible();
  },
);

async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let step = 0; step < 60; step++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

for (const language of ['de', 'en'] as const) {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    test(`keyboard scatter range and shared brush · ${language} · ${width}px`, async ({
      context,
      page,
    }) => {
      test.setTimeout(60_000);
      const german = language === 'de';
      const phone = width === 390;
      const rangeName = german ? 'Bereich eingeben' : 'Enter range';
      const settingsName = german ? 'Diagrammoptionen' : 'Plot options';
      const tableName = german ? 'Tabelle' : 'Table';
      const selected = german ? '1 markiert' : '1 selected';
      const activate = async (target: Locator, onPage = page) => {
        await tabTo(onPage, target);
        await onPage.keyboard.press('Enter');
      };
      await page.setViewportSize({ width, height });
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await go(page, 'mock-0.1', `&lang=${language}&explorer=municipality&scatter=1&logX=1`);
      const panel = page.getByRole('region', { name: 'Explorer', exact: true });
      const range = panel.getByRole('button', { name: rangeName, exact: true });
      const fields = panel.locator('#scatter-range').getByRole('textbox');
      if (phone) await activate(panel.getByRole('button', { name: settingsName }));
      await expect(range).toHaveAttribute('aria-expanded', 'false');
      await expect(fields).toHaveCount(0);
      const drag = panel.getByRole('button', {
        name: german ? 'Bereich markieren' : 'Select area',
      });
      await tabTo(page, drag);
      await page.keyboard.press('Space');
      await expect(
        panel.getByRole('status').filter({ hasText: new RegExp(rangeName) }),
      ).toBeVisible();
      await page.keyboard.press('Space');
      await page.keyboard.press('Tab');
      await expect(range).toBeFocused();
      await page.keyboard.press('Space');
      await expect(fields.first()).toBeFocused();
      await expect(fields.first()).toHaveAccessibleName(
        german ? /^X von, Bevölkerung/ : /^X from, Population/,
      );
      await expect(fields.first()).toHaveAttribute('inputmode', 'decimal');
      await page.keyboard.type('0');
      await page.keyboard.press('Enter');
      await expect(fields.first()).toHaveAttribute('aria-invalid', 'true');
      await expect(panel.getByRole('alert')).toHaveText(
        german
          ? 'Auf einer Log-Achse muss der Wert größer als 0 sein.'
          : 'On a log axis the value must be greater than 0.',
      );
      await page.keyboard.press('Control+a');
      await page.keyboard.type('-1');
      await page.keyboard.press('Enter');
      await expect(fields.first()).toHaveAttribute('aria-invalid', 'true');
      expect(new URL(page.url()).searchParams.has('brush')).toBe(false);
      await page.keyboard.press('Escape');
      await expect(fields.first()).toHaveValue('');
      await expect(panel.getByRole('alert')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(range).toBeFocused();
      await expect(range).toHaveAttribute('aria-expanded', 'false');
      await page.keyboard.press('Enter');
      const values = german
        ? ['60.000', '80.000', '25,5', '60,9']
        : ['60,000', '80,000', '25.5', '60.9'];
      for (const [index, value] of values.entries()) {
        await expect(fields.nth(index)).toBeFocused();
        await page.keyboard.press('Control+a');
        await page.keyboard.type(value);
        await page.keyboard.press(index === values.length - 1 ? 'Enter' : 'Tab');
      }
      await expect(fields.last()).toBeFocused();
      const brushParam = (onPage = page) => new URL(onPage.url()).searchParams.get('brush');
      await expect.poll(() => brushParam()).toBe('60000,80000,25.5,60.9');
      await expect(panel.locator('.result')).toContainText(selected);
      await expect(panel.locator('#scatter-note')).toContainText(selected);
      const rectangle = panel.locator('.brush-rectangle');
      await expect(rectangle).toBeVisible();
      const rectangleStyle = await rectangle.getAttribute('style');
      const expectTable = async (onPage: Page) => {
        const grid = onPage.getByRole('grid');
        await expect(grid).toHaveAttribute('aria-rowcount', '2');
        await expect(
          grid.getByRole('gridcell', { name: 'Tannengrund', exact: true }),
        ).toBeVisible();
      };
      if (!phone) await expectTable(page);

      if (phone)
        await activate(
          page.getByRole('button', { name: german ? 'Atlas-Optionen' : 'Atlas options' }),
        );
      await activate(page.getByRole('button', { name: german ? 'Teilen' : 'Share', exact: true }));
      await expect(page.locator('.share-toast')).toHaveText(
        german ? 'Kartenlink kopiert' : 'Map link copied',
      );
      const link = await page.evaluate(() => navigator.clipboard.readText());
      if (phone) {
        await page.keyboard.press('Escape');
        await expect(page.locator('#atlas-header-utilities')).toBeHidden();
        await activate(panel.getByRole('button', { name: tableName, exact: true }));
        await expectTable(page);
        await activate(
          panel.getByRole('button', { name: german ? 'Diagramm' : 'Plot', exact: true }),
        );
      }
      await activate(
        panel.getByRole('button', {
          name: german ? 'Markierung löschen' : 'Clear selection',
          exact: true,
        }),
      );
      await expect.poll(() => brushParam()).toBeNull();
      await expect(rectangle).toBeHidden();
      for (const field of await fields.all()) await expect(field).toHaveValue('');
      const legend = page.locator('.map-meta button.legend-heading[aria-expanded="true"]');
      if (await legend.isVisible()) await activate(legend);
      expect(
        await page.evaluate(() => document.activeElement?.matches('#scatter-range input')),
      ).toBe(false);
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();

      const shared = await context.newPage();
      await shared.setViewportSize({ width, height });
      await shared.emulateMedia({ reducedMotion: 'reduce' });
      await shared.goto(link);
      expect(brushParam(shared)).toBe('60000,80000,25.5,60.9');
      await expect(shared.locator('.brush-rectangle')).toBeVisible({ timeout: 20_000 });
      if (phone) await activate(shared.getByRole('button', { name: settingsName }), shared);
      const sharedRange = shared.getByRole('button', { name: rangeName, exact: true });
      await expect(sharedRange).toHaveAttribute('aria-expanded', 'false');
      await activate(sharedRange, shared);
      for (const [index, value] of values.entries())
        await expect(shared.locator('#scatter-range input').nth(index)).toHaveValue(value);
      await expect(shared.locator('.brush-rectangle')).toHaveAttribute('style', rectangleStyle!);
      if (phone)
        await activate(shared.getByRole('button', { name: tableName, exact: true }), shared);
      await expectTable(shared);
      await shared.close();
    });
  }
}

test('mouse scatter ranges sync with the fields and typed rectangles stay in the plot', async ({
  page,
}) => {
  await go(page, 'mock-0.1', '&explorer=municipality&scatter=1&logX=1');
  const range = page.getByRole('button', { name: 'Enter range', exact: true });
  await range.click();
  const fields = page.locator('#scatter-range input');
  const brushParam = () => new URL(page.url()).searchParams.get('brush');
  await brush(page, 0.32, 0.25, 0.78, 0.71);
  const original = brushParam()!.split(',').map(Number);
  const expected = [
    ...original
      .slice(0, 2)
      .sort((a, b) => a - b)
      .map((value) => value.toLocaleString('en', { maximumFractionDigits: 0 })),
    ...original
      .slice(2)
      .sort((a, b) => a - b)
      .map((value) =>
        value.toLocaleString('en', { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
      ),
  ];
  for (const [index, value] of expected.entries())
    await expect(fields.nth(index)).toHaveValue(value);
  await fields.first().press('Enter');
  expect(brushParam()!.split(',').map(Number)).toEqual(original);
  await fields.first().fill('60,00');
  await fields.first().press('Enter');
  await expect(fields.first()).toHaveAccessibleDescription('Enter a number.');
  await expect(page.getByRole('alert')).toHaveText('Enter a number.');
  expect(brushParam()!.split(',').map(Number)).toEqual(original);
  await fields.first().press('Escape');
  await expect(fields.first()).toHaveValue(expected[0]);
  await fields.nth(1).fill('900,000,000');
  await fields.nth(1).press('Enter');
  await expect.poll(() => brushParam()?.split(',')[1]).toBe('900000000');
  expect(brushParam()!.split(',').slice(2).map(Number)).toEqual(
    original.slice(2).sort((a, b) => a - b),
  );
  const rectangle = (await page.locator('.brush-rectangle').boundingBox())!;
  const plot = (await page.locator('.chart').boundingBox())!;
  expect(rectangle.x).toBeGreaterThanOrEqual(plot.x + 48);
  expect(rectangle.x + rectangle.width).toBeCloseTo(plot.x + plot.width - 18, 1);
  expect(rectangle.y).toBeGreaterThanOrEqual(plot.y + 10);
  expect(rectangle.y + rectangle.height).toBeLessThanOrEqual(plot.y + plot.height - 26);
  // Dispatch the edits in a single browser task, before Angular renders the parent brush again.
  const commitTogether = (values: string[]) =>
    fields.evaluateAll((inputs, bounds) => {
      inputs.forEach((input, index) => {
        (input as HTMLInputElement).value = bounds[index];
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
    }, values);
  await commitTogether(['60,000', '80,000', '25.5', '60.9']);
  await expect.poll(brushParam).toBe('60000,80000,25.5,60.9');
  await commitTogether(['', '', '', '']);
  await expect.poll(brushParam).toBeNull();
  for (const field of await fields.all()) await expect(field).toHaveValue('');

  if (hasAustria) {
    await go(page, 'at', '&explorer=municipality&scatter=1&x=built.share');
    await range.click();
    await expect(fields.first()).toHaveAccessibleName(/^X from, .* \(%\)$/);
    await fields.first().fill('4.0');
    await fields.first().press('Enter');
    await expect.poll(() => brushParam()?.split(',')[0]).toBe('0.04');
  }
});

for (const [width, height] of [
  [1600, 1000],
  [390, 844],
]) {
  for (const language of ['en', 'de']) {
    test(`A2 screenshots · ${language} · ${width}×${height}`, async ({ page }) => {
      test.skip(
        !hasAustria || !screenshotDir,
        'Set ATLAS_A2_SCREEN_DIR with the Austria release installed',
      );
      test.setTimeout(60_000);
      const german = language === 'de';
      await page.setViewportSize({ width, height });
      const save = (view: string) =>
        page.screenshot({
          path: join(screenshotDir!, `${view}-${language}-${width}x${height}.png`),
        });
      for (const [name, id] of [
        ['Graz', graz],
        ['Hallstatt', hallstatt],
      ]) {
        await go(page, 'at', `&city=${encodeURIComponent(id)}`);
        if (german) await setHeaderLanguage(page, 'de');
        await expect(city(page, german).getByRole('heading', { name, exact: true })).toBeVisible();
        await city(page, german)
          .getByRole('tab', { name: german ? 'Klima & Natur' : 'Climate & nature' })
          .click();
        await expect(city(page, german).locator('.mix-list li').first()).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.__atlas?.lineIdle)).toBe(true);
        await save(name.toLowerCase());
      }
      await page
        .getByRole('button', {
          name: german ? 'Gemeindeprofil schließen' : 'Close municipality profile',
        })
        .click();
      await page.getByRole('button', { name: german ? 'Städte' : 'Cities', exact: true }).click();
      const index = page.getByRole('dialog', { name: german ? 'Städte' : 'Cities' });
      await expect(index.getByRole('button', { name: /^Graz / })).toBeVisible();
      await save('cities');
      await page.keyboard.press('Escape');
      const { panel } = await openScatter(page, german);
      if (width === 390) {
        await panel
          .getByRole('button', { name: german ? 'Diagrammoptionen' : 'Plot options' })
          .click();
      }
      await panel
        .getByRole('checkbox', { name: german ? 'Logarithmische X-Achse' : 'Logarithmic X axis' })
        .check();
      await panel
        .getByRole('checkbox', { name: german ? 'Logarithmische Y-Achse' : 'Logarithmic Y axis' })
        .check();
      await brush(page, 0.34, 0.32, 0.69, 0.65, german);
      if (width === 390) {
        await save('scatter-brush');
        await panel
          .getByRole('button', { name: german ? 'Tabelle' : 'Table', exact: true })
          .click();
      }
      await expect(panel.getByRole('grid')).not.toHaveAttribute('aria-rowcount', '2250');
      await expect(panel.getByRole('grid')).not.toHaveAttribute('aria-rowcount', '1');
      await expect(panel.locator('.entry').first()).toBeInViewport();
      await panel.locator('.scatter-toggle').hover();
      await save(width === 390 ? 'scatter-filtered-table' : 'scatter-brush');
    });
  }
}
