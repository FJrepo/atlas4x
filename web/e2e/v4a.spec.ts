import { openHeaderOptions, openPhoneSearch } from './masthead';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import { center, RADIUS, WIDTH } from '../src/app/core/grid/grid';

const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const at = existsSync(aliases)
  ? (JSON.parse(readFileSync(aliases, 'utf8')).at as string)
  : undefined;
const hasAustria =
  !!at && existsSync(new URL(`${at}/explorer/municipality/unemployment.aest.json`, releases));
const stem = process.env['ATLAS_V4A_SCREEN_DIR'];

const translations = {
  de: {
    search: 'Orte suchen',
    municipality: 'Gemeinde',
    state: 'Bundesland',
    district: 'Bezirk',
    city: 'Gemeindeprofil',
    inspector: 'Felddetails',
    title: 'Österreich',
    details: 'Datenstand & Ausgabe',
    vintage: 'Datenstand',
    totals: 'Kartenfelder',
    close: 'Explorer schließen',
    share: 'Teilen',
    scatter: 'Streudiagramm',
    brush: 'Bereich markieren',
    clear: 'Markierung löschen',
    level: 'Verwaltungsebene',
    parent: 'Nach Bundesland oder Bezirk filtern',
    filter: 'Nach Namen filtern',
    x: 'X-Achse',
    y: 'Y-Achse',
    logX: 'Logarithmische X-Achse',
    logY: 'Logarithmische Y-Achse',
    rate: /^Arbeitslosenquote/,
    percent: '1,7\u00a0%',
    all: /^Alle/,
  },
  en: {
    search: 'Search places',
    municipality: 'Municipality',
    state: 'State',
    district: 'District',
    city: 'Municipality profile',
    inspector: 'Tile inspector',
    title: 'Austria',
    details: 'Data & edition',
    vintage: 'Data vintage',
    totals: 'Map tiles',
    close: 'Close Explorer',
    share: 'Share',
    scatter: 'Scatter plot',
    brush: 'Select area',
    clear: 'Clear selection',
    level: 'Administrative level',
    parent: 'Filter by state or district',
    filter: 'Filter by name',
    x: 'X axis',
    y: 'Y axis',
    logX: 'Logarithmic X axis',
    logY: 'Logarithmic Y axis',
    rate: /^Unemployment share/,
    percent: '1.7%',
    all: /^All/,
  },
};

async function screen(page: Page, name: string) {
  if (!stem) return;
  await expect
    .poll(() => page.evaluate(() => window.__atlas?.lineIdle && window.__atlas.labelIdle))
    .toBe(true);
  await page.screenshot({ path: join(stem, name + '.png'), scale: 'css' });
}

async function assertHeader(page: Page) {
  const violations = await page.locator('.masthead').evaluate((header) => {
    function inspect(elements: Element[]) {
      const boxes = elements
        .map((element) => ({
          label:
            element.textContent?.trim() || element.getAttribute('aria-label') || element.className,
          rect: element.getBoundingClientRect(),
        }))
        .filter(({ rect }) => rect.width && rect.height);
      const errors = [];
      for (const [i, { label, rect }] of boxes.entries()) {
        if (rect.left < 0 || rect.right > window.innerWidth + 0.5)
          errors.push(`${label} overflows`);
        for (const { label: other, rect: box } of boxes.slice(i + 1)) {
          if (
            Math.min(rect.right, box.right) - Math.max(rect.left, box.left) > 0.5 &&
            Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top) > 0.5
          ) {
            errors.push(`${label} overlaps ${other}`);
          }
        }
      }
      return errors;
    }
    return [
      ...inspect([
        ...header.querySelectorAll(
          ':scope > .brand, :scope > .release-details-button, :scope > .primary-tools, :scope > .header-actions, :scope > .utilities-trigger',
        ),
      ]),
      ...inspect([
        ...header.querySelectorAll('.brand-mark, .brand-title, .release-details-button'),
      ]),
      ...inspect([...header.querySelectorAll('.wordmark, h1')]),
      ...inspect([
        ...header.querySelectorAll(
          '.primary-tools > *, .header-actions > button, .language > button',
        ),
      ]),
    ];
  });
  expect(violations).toEqual([]);
}

async function assertRegionFits(
  page: Page,
  tiles: { q: number[]; r: number[] },
  overview: number,
  minimum: number,
) {
  await expect
    .poll(() => page.evaluate(() => window.__atlas?.view?.zoom ?? 0))
    .toBeGreaterThan(overview);
  const { indices, view } = await page.evaluate(() => ({
    indices: window.__atlas!.explorerTiles,
    view: window.__atlas!.view!,
  }));
  expect(indices.length).toBeGreaterThan(minimum);
  const viewport = page.viewportSize()!;
  const space = (await page.locator('.map-space').boundingBox())!;
  for (const i of indices) {
    const [x, y] = center(tiles.q[i], tiles.r[i]);
    const px = viewport.width / 2 + ((x - view.x) * view.zoom) / WIDTH;
    const py = viewport.height / 2 - ((y - view.y) * view.zoom) / WIDTH;
    const halfHeight = (RADIUS * view.zoom) / WIDTH;
    expect(px - view.zoom / 2).toBeGreaterThanOrEqual(space.x - 1);
    expect(px + view.zoom / 2).toBeLessThanOrEqual(space.x + space.width + 1);
    expect(py - halfHeight).toBeGreaterThanOrEqual(space.y - 1);
    expect(py + halfHeight).toBeLessThanOrEqual(space.y + space.height + 1);
  }
}

for (const locale of ['de', 'en'] as const) {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    const t = translations[locale];
    const prefix = `${locale}-${width}`;
    test.describe(prefix, () => {
      test.skip(!hasAustria, 'Requires the published Austria release');
      test.use({
        locale: locale === 'de' ? 'de-AT' : 'en-US',
        viewport: { width, height },
        reducedMotion: 'reduce',
      });
      test.beforeEach(async ({ page }) => {
        await page.goto('/?release=at');
        await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
      });

      test('region searches fit the map, and municipality results show their state', async ({
        page,
      }) => {
        const response = await page.request.get(
          `/releases/${encodeURIComponent(at!)}/tiles/index.json`,
        );
        expect(response.ok()).toBe(true);
        const tiles = await response.json();
        const overview = await page.evaluate(() => window.__atlas!.view!.zoom);
        const search = page.getByRole('combobox', { name: t.search });
        const list = page.getByRole('listbox', { name: t.search });

        await openPhoneSearch(page);
        await search.fill('Warth');
        await expect(
          list.getByRole('option', { name: new RegExp(`^Warth · ${t.municipality} `) }),
        ).toHaveText([/Niederösterreich|Vorarlberg/, /Niederösterreich|Vorarlberg/]);
        await expect(
          list.getByRole('option', {
            name: `Warth · ${t.municipality} Niederösterreich`,
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          list.getByRole('option', { name: `Warth · ${t.municipality} Vorarlberg`, exact: true }),
        ).toBeVisible();
        await screen(page, prefix + '-search');

        await openPhoneSearch(page);
        await search.fill('Steiermark');
        await list
          .getByRole('option', { name: new RegExp(`^Steiermark \\(Styria\\) · ${t.state} `) })
          .click();
        await expect(page.locator('.area-inspector h2')).toHaveText(
          locale === 'de' ? 'Steiermark' : 'Styria',
        );
        await expect(page.locator('.area-inspector .tile-admin')).toHaveText(t.state);
        await assertRegionFits(page, tiles, overview, 800);
        await expect(page.getByRole('complementary', { name: t.inspector })).toHaveCount(0);
        await expect.poll(() => page.evaluate(() => window.__atlas?.selected)).toBeNull();
        await screen(page, prefix + '-state');

        await openPhoneSearch(page);
        await search.fill('Moedling');
        const options = list.getByRole('option');
        await expect(options.first().locator('.result-name')).toHaveText('Mödling');
        await list.getByRole('option', { name: new RegExp(`^Mödling · ${t.district} `) }).click();
        await expect(page.locator('.area-inspector h2')).toHaveText('Mödling');
        await expect(page.locator('.area-inspector .tile-admin')).toHaveText(t.district);
        await assertRegionFits(page, tiles, overview, 8);
        await expect(page.getByRole('complementary', { name: t.inspector })).toHaveCount(0);
        await screen(page, prefix + '-district');

        await openPhoneSearch(page);
        await search.fill('Moedling');
        await list
          .getByRole('option', {
            name: new RegExp(`^Mödling · ${t.municipality} Niederösterreich$`),
          })
          .click();
        await expect(
          page
            .getByRole('complementary', { name: t.city })
            .getByRole('heading', { name: 'Mödling', exact: true }),
        ).toBeVisible();
        await expect(page.locator('.area-inspector')).toHaveCount(0);
      });

      test('compact header has the complete title, and release details contain dates and totals', async ({
        page,
      }) => {
        await assertHeader(page);
        await expect(page.getByRole('heading', { level: 1, name: t.title })).toBeVisible();
        expect(
          await page.locator('.brand h1').evaluate((element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            return range.getClientRects().length;
          }),
        ).toBe(1);
        await expect(page.locator('.release-totals')).toBeHidden();
        await screen(page, prefix + '-header');
        await page.getByRole('button', { name: t.details }).click();
        const details = page.locator('#vintage-details');
        await expect(
          details.getByRole('heading', { name: new RegExp(t.vintage + ' \\d{4}') }),
        ).toBeVisible();
        await expect(details.locator('.release-tiles')).toContainText(t.totals);
        await expect(details.locator('.coverage-totals')).toBeVisible();
        await screen(page, prefix + '-details');
        await page.keyboard.press('Escape');
        await expect(details).toBeHidden();
        if (width === 1440) {
          for (const w of [
            390, 430, 640, 655, 656, 1024, 1087, 1088, 1280, 1441, 1536, 1599, 1600, 1680, 1920,
          ]) {
            await page.setViewportSize({ width: w, height });
            await assertHeader(page);
          }
          await expect(page.locator('.release-totals')).toBeHidden();
          await page.getByRole('button', { name: t.details }).click();
          await expect(details.locator('.release-tiles')).toContainText(t.totals);
        }
      });

      test('Explorer freezes names, formats shares and copies a brushed analysis', async ({
        page,
        context,
      }) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write']);
        const overviewZoom = await page.evaluate(() => window.__atlas!.view!.zoom);
        await page.evaluate(() => {
          const ticks: string[] = [];
          Object.assign(window, { v4aTicks: ticks });
          const fillText = CanvasRenderingContext2D.prototype.fillText;
          CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
            if (this.canvas.closest('.chart') && text.includes('%')) ticks.push(text);
            if (maxWidth === undefined) fillText.call(this, text, x, y);
            else fillText.call(this, text, x, y, maxWidth);
          };
        });
        await page.getByRole('button', { name: 'Explorer', exact: true }).click();
        const panel = page.locator('#atlas-explorer');
        const body = panel.locator('.table-scroll');
        const name = panel.locator('.heading .name-column');
        const entry = body.locator('.entry .name-column').first();
        await expect(entry).toBeInViewport();
        if (width === 390) {
          await expect
            .poll(() => page.evaluate(() => window.__atlas!.view!.zoom))
            .toBeGreaterThan(overviewZoom * 0.55);
        }
        // All 29 columns scroll sideways; the overview fits the panel.
        await panel.getByRole('button', { name: t.all }).click();
        const original = (await name.boundingBox())!.x;
        const lastMetric = panel.getByRole('columnheader').last();
        await expect(lastMetric).not.toBeInViewport();
        await body.evaluate((element) => {
          element.scrollLeft = element.scrollWidth;
        });
        await expect(lastMetric).toBeInViewport({ ratio: 0.8 });
        await expect.poll(async () => (await name.boundingBox())!.x).toBeCloseTo(original);
        await expect.poll(async () => (await entry.boundingBox())!.x).toBeCloseTo(original);
        await body.evaluate((element) => {
          element.scrollTop = 2000;
        });
        await expect
          .poll(() => body.locator('.entry').first().getAttribute('aria-rowindex'))
          .toMatch(/^[2-9]\d$/);
        await expect.poll(async () => (await entry.boundingBox())!.x).toBeCloseTo(original);
        await screen(page, prefix + '-frozen-name');
        await body.evaluate((element) => {
          element.scrollLeft = 0;
        });

        const filter = panel.getByRole('searchbox', { name: t.filter });
        const rate = panel.getByRole('columnheader', { name: t.rate });
        await filter.fill('Abfaltersbach');
        const rateIndex = await rate.evaluate((element) =>
          [...element.parentElement!.children].indexOf(element),
        );
        await expect(body.getByRole('gridcell').nth(rateIndex)).toHaveText(t.percent);
        const scatterToggle =
          width === 390
            ? panel.locator('.scatter-toggle')
            : panel.getByRole('button', { name: t.scatter });
        await scatterToggle.click();
        const chartOptions = panel.getByRole('button', {
          name: locale === 'de' ? 'Diagrammoptionen' : 'Plot options',
          exact: true,
        });
        if (width === 390) await chartOptions.click();
        const x = panel.getByRole('combobox', { name: t.x, exact: true });
        const y = panel.getByRole('combobox', { name: t.y, exact: true });
        await x.selectOption('unemployment.aest');
        await y.selectOption('pop.total');
        const plot = panel.locator('.chart');
        await expect(plot.locator('canvas')).toBeVisible();
        await expect
          .poll(() =>
            page.evaluate(() => (window as Window & { v4aTicks: string[] }).v4aTicks.length),
          )
          .toBeGreaterThan(0);

        const point = await plot.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
          const pixels = canvas
            .getContext('2d')!
            .getImageData(0, 0, canvas.width, canvas.height).data;
          let count = 0;
          let x = 0;
          let y = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            const [r, g, b, a] = pixels.subarray(i, i + 4);
            if (a > 100 && r < 130 && g > 140 && g > r * 1.25 && b > r * 1.25) {
              const index = i / 4;
              count++;
              x += (index % canvas.width) + 0.5;
              y += Math.floor(index / canvas.width) + 0.5;
            }
          }
          if (!count) return null;
          const box = canvas.getBoundingClientRect();
          return {
            x: box.left + ((x / count) * box.width) / canvas.width,
            y: box.top + ((y / count) * box.height) / canvas.height,
          };
        });
        expect(point).not.toBeNull();
        await page.mouse.move(point!.x, point!.y);
        await expect(plot.getByText(/Abfaltersbach/)).toContainText(t.percent);
        await screen(page, prefix + '-percent-chart');

        const phoneDisplay = async (part: 'plot' | 'table') => {
          if (width > 640) return;
          await panel
            .getByRole('button', {
              name:
                part === 'table'
                  ? locale === 'de'
                    ? 'Tabelle'
                    : 'Table'
                  : locale === 'de'
                    ? 'Diagramm'
                    : 'Plot',
              exact: true,
            })
            .click();
        };
        await phoneDisplay('table');
        await filter.fill('Graz');
        const parent = panel.getByRole('combobox', { name: t.parent });
        await parent.selectOption('AT:state:2026:6');
        const sort = rate.getByRole('button', { name: t.rate });
        await sort.evaluate((button) =>
          button.scrollIntoView({ block: 'nearest', inline: 'center' }),
        );
        await sort.click();
        await sort.click();
        await expect(rate).toHaveAttribute('aria-sort', 'descending');
        const result = panel.locator('.result');
        const unbrushed = await result.innerText();
        await phoneDisplay('plot');
        await panel.getByRole('checkbox', { name: t.logX }).check();
        await panel.getByRole('checkbox', { name: t.logY }).check();
        await panel.getByRole('button', { name: t.brush }).click();
        const target = panel.locator('.brush-target');
        await expect(target).toBeVisible();
        const box = (await target.boundingBox())!;
        await target.hover({ position: { x: box.width * 0.29, y: box.height * 0.28 } });
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.76, { steps: 8 });
        await page.mouse.up();
        await expect(panel.getByRole('button', { name: t.clear })).toBeVisible();
        await phoneDisplay('table');
        await expect(result).not.toHaveText(unbrushed);
        const brushed = await result.innerText();
        const expectedRows = await body.locator('.name-column').allTextContents();
        expect(expectedRows.length).toBeGreaterThan(0);
        await openHeaderOptions(page);
        await page.getByRole('button', { name: t.share, exact: true }).click();
        await expect(page.locator('.share-toast')).toBeVisible();
        const shared = await page.evaluate(() => navigator.clipboard.readText());
        expect(new URL(shared).searchParams.get('brush')).toBeTruthy();
        await page.goto(shared);
        await phoneDisplay('table');
        await expect(filter).toHaveValue('Graz');
        await expect(parent).toHaveValue('AT:state:2026:6');
        await expect(panel.getByRole('combobox', { name: t.level })).toHaveValue('municipality');
        await expect(rate).toHaveAttribute('aria-sort', 'descending');
        await expect(result).toHaveText(brushed);
        await expect(body.locator('.name-column')).toHaveText(expectedRows);
        await phoneDisplay('plot');
        if (width === 390) await chartOptions.click();
        await expect(x).toHaveValue('unemployment.aest');
        await expect(y).toHaveValue('pop.total');
        await expect(panel.getByRole('checkbox', { name: t.logX })).toBeChecked();
        await expect(panel.getByRole('checkbox', { name: t.logY })).toBeChecked();
        await expect(panel.locator('.brush-rectangle')).toBeVisible();
        await screen(page, prefix + '-shared-analysis');
        await panel.getByRole('button', { name: t.close }).click();
        await expect.poll(() => new URL(page.url()).searchParams.get('brush')).toBeNull();
      });
    });
  }
}
