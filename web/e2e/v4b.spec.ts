import { openHeaderOptions } from './masthead';
import { openLegendSigns } from './legend';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import { center, RADIUS, tileKey, WIDTH } from '../src/app/core/grid/grid';
import { fogTiles } from '../src/app/core/release/tile-coverage';
import type {
  CountryShares,
  Manifest,
  TileIndex,
  MetricData,
} from '../src/app/core/release/release';
import { coverageBounds } from '../src/app/map/map-fit';
import { fogWeights } from '../src/app/map/fog-edge';
import { mapTheme } from '../src/app/map/map-theme';
import { hexColor } from '../src/app/map/palette';

const root = new URL('../../data/releases/', import.meta.url);
const read = <T>(path: string, base = root): T =>
  JSON.parse(readFileSync(new URL(path, base), 'utf8'));
const alias = existsSync(new URL('aliases.json', root))
  ? read<Record<string, string>>('aliases.json').at
  : undefined;
const edition = new URL(`${alias}/`, root);
const available = existsSync(new URL('manifest.json', edition));
const screenshots = process.env['ATLAS_V4B_SCREEN_DIR'];

async function settle(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            !!(
              window.__atlas?.ready &&
              window.__atlas.view &&
              window.__atlas.labelIdle &&
              window.__atlas.lineIdle
            ),
        ),
      { timeout: 15_000 },
    )
    .toBe(true);
}

async function fitted(page: Page, bounds: readonly number[]) {
  const box = (await page.locator('.map-space').boundingBox())!;
  const { view, viewport } = await page.evaluate(() => ({
    view: window.__atlas!.view!,
    viewport: window.__atlas!.viewport,
  }));
  const [west, south, east, north] = bounds;
  const x = (n: number) => viewport.width / 2 + ((n - view.x) * view.zoom) / WIDTH;
  const y = (n: number) => viewport.height / 2 - ((n - view.y) * view.zoom) / WIDTH;
  expect(x(west)).toBeGreaterThanOrEqual(box.x);
  expect(x(east)).toBeLessThanOrEqual(box.x + box.width);
  expect(y(north)).toBeGreaterThanOrEqual(box.y);
  expect(y(south)).toBeLessThanOrEqual(box.y + box.height);
  return { box, view, width: x(east) - x(west) };
}

for (const [width, height] of [
  [390, 844],
  [1440, 900],
  [1600, 1000],
] as const) {
  for (const locale of ['de', 'en'] as const) {
    const phone = width === 390;
    const de = locale === 'de';
    test(
      `V4b visual review · ${locale} · ${width}×${height}`,
      { tag: '@swiftshader' },
      async ({ page }) => {
        test.skip(!available, 'Requires the published Austria edition');
        test.setTimeout(75_000);
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.addInitScript(
          (locale) => Object.defineProperty(navigator, 'language', { get: () => locale }),
          locale,
        );
        const current = read<Manifest>('manifest.json', edition);
        const raw = read<Omit<TileIndex, 'q' | 'r'> & { q: number[]; r: number[] }>(
          'tiles/index.json',
          edition,
        );
        const tiles: TileIndex = {
          ...raw,
          q: Int32Array.from(raw.q),
          r: Int32Array.from(raw.r),
          byKey: new Map(raw.q.map((q, i) => [tileKey(q, raw.r[i]), i])),
        };
        const fog = fogTiles(
          tiles,
          current.countries,
          read<CountryShares>('tiles/country-shares.json', edition),
        );
        const bounds = coverageBounds(tiles, fog)!;
        const edge = fogWeights(tiles, fog).findIndex((weight, i) => fog[i] && weight === 0);
        const save = async (name: string) => {
          if (screenshots) {
            await settle(page);
            await page.screenshot({
              path: join(screenshots, 'after', `${width}x${height}-${locale}-${name}.png`),
              animations: 'disabled',
            });
          }
        };
        const open = async (query = '') => {
          await page.goto('/?release=at' + query);
          await settle(page);
        };
        const fill = (index: number) => page.evaluate((i) => window.__atlas!.debugFill(i)!, index);
        const latticeColor = (theme: 'dark' | 'light') => {
          const palette = mapTheme(theme);
          const [r, g, b] = palette.lattice(palette.outside).map(Math.round);
          return hexColor(r, g, b);
        };

        await open();
        const overview = await fitted(page, bounds);
        if (phone) expect(overview.width).toBeGreaterThan(width * 0.9);
        expect(await fill(edge)).toBe(latticeColor('dark'));
        expect(await page.evaluate(() => window.__atlas!.visibleLabels)).toContain('Wien');
        await save('overview');
        if (phone) {
          await expect(page.locator('.dock-help')).toBeHidden();
          const details = page.getByRole('button', {
            name: de ? 'Datenstand & Ausgabe' : 'Data & edition',
          });
          const picker = page.getByRole('combobox', {
            name: de ? 'Ausgabe wechseln' : 'Change edition',
          });
          await expect(picker).toBeHidden();
          await details.click();
          await expect(picker).toBeEnabled();
          await expect(picker).toHaveValue('');
          await expect(details).toHaveText(/^\s*(?:Ausgabe|Edition) \d+ \(2026\)\s*$/);
          await expect(details).toHaveAttribute('aria-pressed', 'true');
          await page.locator('.vintage-close').click();
          await expect(details).toBeFocused();
          await expect(details).toHaveAttribute('aria-pressed', 'false');
          const layer = page.getByRole('checkbox', {
            name: de ? 'Landesgrenzen' : 'State borders',
          });
          await expect(layer).toBeHidden();
          await page.getByRole('button', { name: de ? 'Ebenen' : 'Layers', exact: true }).click();
          await layer.check();
          await expect
            .poll(() => page.evaluate(() => window.__atlas!.stateBordersVisible))
            .toBe(true);
          await layer.uncheck();
          await page.keyboard.press('Escape');
          await expect(layer).toBeHidden();
        }

        await page
          .getByRole('button', { name: de ? 'Bevölkerung' : 'Population', exact: true })
          .click();
        await expect.poll(() => page.evaluate(() => window.__atlas!.lens)).toBe('population');
        const { values } = read<MetricData>('tiles/pop.total.json', edition);
        let low = -1;
        let high = -1;
        values.forEach((value, i) => {
          if (fog[i] || typeof value !== 'number') return;
          if (low < 0 || value < Number(values[low])) low = i;
          if (high < 0 || value > Number(values[high])) high = i;
        });
        const nightColors = [await fill(low), await fill(high)];
        expect(nightColors).toEqual(['#440154', '#fde725']);
        expect(await fill(edge)).toBe(latticeColor('dark'));
        await save('population-dark');
        await openHeaderOptions(page);
        await page
          .getByRole('button', { name: de ? 'Helle Karte' : 'Light map', exact: true })
          .click();
        if (phone) await page.keyboard.press('Escape');
        await expect.poll(() => fill(edge)).toBe(latticeColor('light'));
        expect([await fill(low), await fill(high)]).toEqual(['#472d7b', '#fde725']);
        await save('population-light');
        await openHeaderOptions(page);
        await page
          .getByRole('button', { name: de ? 'Nachtatlas' : 'Night atlas', exact: true })
          .click();
        if (phone) await page.keyboard.press('Escape');

        await open('&view=4425000,2686000,48');
        const regional = await page.evaluate(() => ({
          labels: window.__atlas!.visibleLabels,
          chips: window.__atlas!.visibleBannerChips,
        }));
        expect(regional.labels).toContain('Innsbruck');
        expect(regional.labels.length).toBeLessThan(phone ? 22 : 55);
        expect(regional.chips).not.toContain('Kufstein');
        await expect
          .poll(() => page.evaluate(() => window.__atlas!.visibleBannerChips))
          .toContain('Innsbruck');
        await save('tyrol');
        const signs = await openLegendSigns(page);
        const jobs = signs.getByText(de ? 'Beschäftigte' : 'Jobs', { exact: true });
        await expect(jobs).toBeVisible();
        await expect(jobs).toHaveAttribute(
          'title',
          de ? 'Aktentasche: Beschäftigte am Arbeitsort' : 'Briefcase: local employment',
        );

        await open();
        const explorer = page.getByRole('button', { name: 'Explorer', exact: true });
        await explorer.click();
        const panel = page.getByRole('region', { name: 'Explorer', exact: true });
        const grid = panel.getByRole('grid');
        const sheet = panel.getByRole('combobox', {
          name: de ? 'Explorer-Höhe' : 'Explorer height',
        });
        const table = () =>
          panel.getByRole('button', { name: de ? 'Tabelle' : 'Table', exact: true }).click();
        const plotButton = () =>
          panel.getByRole('button', { name: de ? 'Diagramm' : 'Plot', exact: true }).click();
        const filter = panel.getByRole('searchbox');
        await expect(grid).toBeVisible();
        if (phone) {
          await expect
            .poll(async () => (await fitted(page, bounds)).box.height)
            .toBeGreaterThanOrEqual(height * 0.2);
          expect(
            (await panel.locator('.table-scroll').boundingBox())!.height,
          ).toBeGreaterThanOrEqual(4 * 32);
          await expect(sheet).toHaveValue('half');
        }
        await panel
          .getByRole('group', { name: de ? 'Spalten' : 'Columns' })
          .getByRole('button', { name: de ? 'Bevölkerung' : 'Population' })
          .click();
        const built = panel.getByRole('button', {
          name: de ? /^Bebauung Anteil$/ : /^Built-up share$/i,
        });
        const method = built
          .locator('..')
          .getByRole('button', { name: de ? 'Methode für Bebauung' : 'Method for Built-up' });
        await method.press('Enter');
        await expect(panel.locator('#explorer-value-details:popover-open')).toContainText(
          de ? 'Bebauungsanteil' : /Built-up share/i,
        );
        await page.keyboard.press('Escape');
        expect(await built.evaluate((el) => getComputedStyle(el).hyphens)).toBe('manual');
        await save(phone ? 'explorer-half' : 'explorer-table');

        await panel.locator('.scatter-toggle').click();
        if (phone) {
          await expect(panel.locator('.axis-summary')).toContainText(
            de ? 'Bevölkerung · Log' : 'Population · Log',
          );
        } else {
          await expect(
            panel.getByRole('checkbox', {
              name: de ? 'Logarithmische X-Achse' : 'Logarithmic X axis',
            }),
          ).toBeChecked();
        }
        const canvas = panel.locator('.chart canvas').first();
        await expect(canvas).toBeVisible();
        if (phone) {
          await expect(grid).toBeHidden();
          expect((await page.locator('.map-space').boundingBox())!.height).toBeGreaterThanOrEqual(
            height * 0.2,
          );
        }
        expect((await canvas.boundingBox())!.height).toBeGreaterThan(phone ? 100 : 185);
        await save('scatter');

        if (phone) await table();
        await filter.fill('Abfaltersbach');
        if (phone) await plotButton();
        await expect(panel.locator('#scatter-note')).toContainText(
          de ? '1 dargestellt' : '1 plotted',
        );
        // The default plot colours points by state. The sole result has one matching swatch.
        const swatch = panel.locator('.scatter-legend .swatch');
        await expect(swatch).toHaveCount(1);
        const colour = await swatch.evaluate((el) => getComputedStyle(el).backgroundColor);
        const rgb = colour.match(/\d+/g)!.map(Number);
        const tooltip = page.locator('.scatter-tooltip');
        let x = 0;
        let y = 0;
        await expect(async () => {
          const point = await canvas.evaluate((element: HTMLCanvasElement, colour) => {
            const { width, height } = element;
            const pixels = element.getContext('2d')!.getImageData(0, 0, width, height).data;
            let sumX = 0;
            let sumY = 0;
            let count = 0;
            for (let i = 0; i < pixels.length; i += 4) {
              if (pixels[i + 3] < 200 || !colour.every((value, c) => pixels[i + c] === value))
                continue;
              sumX += (i / 4) % width;
              sumY += Math.floor(i / 4 / width);
              count++;
            }
            return count ? { x: sumX / count / width, y: sumY / count / height } : null;
          }, rgb);
          expect(point).not.toBeNull();
          const plot = (await canvas.boundingBox())!;
          x = plot.x + point!.x * plot.width;
          y = plot.y + point!.y * plot.height;
          await page.mouse.move(x, y);
          await expect(tooltip).toContainText('Abfaltersbach', { timeout: 750 });
        }).toPass({ timeout: 5_000 });
        await expect(tooltip).toHaveCSS('background-color', 'rgb(20, 35, 56)');
        await page.mouse.click(x, y);
        const city = page.getByRole('complementary', {
          name: de ? 'Gemeindeprofil' : 'Municipality profile',
        });
        await expect(
          city.getByRole('heading', { name: 'Abfaltersbach', exact: true }),
        ).toBeVisible();
        if (phone) {
          await expect(city.locator('.city-badge')).toBeVisible();
          await expect(city.locator('.ranks')).toBeVisible();
          await save('city-selection');
        }
        await city.locator('button.close').click();
        if (phone) await table();
        await expect(panel.getByRole('row', { selected: true })).toContainText('Abfaltersbach');
        await expect(panel.locator('.pinned-row')).toHaveCount(0);
        if (phone) {
          await sheet.selectOption('peek');
          const selection = await page.evaluate(() => ({
            key: window.__atlas!.selected!,
            view: window.__atlas!.view!,
          }));
          const [q, r] = selection.key.split('_').map(Number);
          const [, northing] = center(q, r);
          const vertical =
            height / 2 - ((northing - selection.view.y) * selection.view.zoom) / WIDTH;
          const space = (await page.locator('.map-space').boundingBox())!;
          expect(space.height).toBeGreaterThanOrEqual(height * 0.4);
          expect(vertical).toBeGreaterThan(space.y - (RADIUS / WIDTH) * selection.view.zoom);
          expect(vertical).toBeLessThan(space.y + space.height);
          await save('explorer-peek');
          await sheet.selectOption('full');
          await plotButton();
          await expect(canvas).toBeVisible();
          await save('scatter-full');
        }
        await explorer.click();
        if (phone) {
          await page
            .getByRole('button', { name: de ? 'Felddetails schließen' : 'Close tile inspector' })
            .click();
          await page.locator('.zoom-tools button').last().click();
          await expect
            .poll(async () => (await fitted(page, bounds)).view.zoom)
            .toBeCloseTo(overview.view.zoom, 5);
          await open('&city=AT%3Agem%3A2026%3A60101');
          await expect(city.getByRole('heading', { name: 'Graz', exact: true })).toBeVisible();
          await save('graz');
        }
        expect(errors).toEqual([]);
      },
    );
  }
}
