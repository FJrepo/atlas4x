import { setHeaderLanguage } from './masthead';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import { center, RADIUS, WIDTH } from '../src/app/core/grid/grid';
import type { MetricData } from '../src/app/core/release/release';
import { contrast, mapTheme, type ThemeId } from '../src/app/map/map-theme';
import { hexColor, rgb } from '../src/app/map/palette';
import { preserveMapPixels } from './canvas-pixels';
import { chooseLens, legendDisclosure, openLayers, openLegendSigns } from './legend';

const releaseRoot = new URL('../../data/releases/', import.meta.url);
const aliasFile = new URL('aliases.json', releaseRoot);
const alias = existsSync(aliasFile) ? JSON.parse(readFileSync(aliasFile, 'utf8'))['at'] : undefined;
const realAustria =
  typeof alias === 'string' &&
  existsSync(new URL(encodeURIComponent(alias) + '/manifest.json', releaseRoot));
const tileKey = '631_648';
const [east, north] = center(631, 648);

async function expectSelectedEdge(page: Page, themeId: ThemeId) {
  const theme = mapTheme(themeId);
  await expect
    .poll(() =>
      page.locator('.map-canvas canvas').evaluate(
        (canvas: HTMLCanvasElement, { east, north, tileWidth, core, casing }) => {
          const view = window.__atlas!.view!;
          const ratio = canvas.width / canvas.clientWidth;
          const tilePixels = view.zoom * ratio;
          const centerX = canvas.width / 2 + ((east - view.x) / tileWidth) * tilePixels;
          const centerY = canvas.height / 2 - ((north - view.y) / tileWidth) * tilePixels;
          const edgeY = Math.sqrt(3) / 4;
          // A label can cross one edge. Sample each edge centre for a complete cased stroke.
          const edges = [
            [0.5, 0],
            [0.25, edgeY],
            [-0.25, edgeY],
            [-0.5, 0],
            [-0.25, -edgeY],
            [0.25, -edgeY],
          ];
          const sample = document.createElement('canvas');
          sample.width = sample.height = Math.round(8 * ratio);
          const context = sample.getContext('2d')!;
          return edges.some(([dx, dy]) => {
            const x = centerX + dx * tilePixels;
            const y = centerY + dy * tilePixels;
            context.clearRect(0, 0, sample.width, sample.height);
            context.drawImage(
              canvas,
              -Math.round(x - sample.width / 2),
              -Math.round(y - sample.height / 2),
            );
            const { data } = context.getImageData(0, 0, sample.width, sample.height);
            const matches = (color: number[], i: number) =>
              color.every((channel, offset) => Math.abs(channel - data[i + offset]) <= 8);
            let hasCore = false;
            let hasCasing = false;
            for (let i = 0; i < data.length; i += 4) {
              hasCore ||= matches(core, i);
              hasCasing ||= matches(casing, i);
            }
            return hasCore && hasCasing;
          });
        },
        {
          east,
          north,
          tileWidth: WIDTH,
          core: rgb(theme.selection),
          casing: rgb(theme.selectionCasing),
        },
      ),
    )
    .toBe(true);
}

async function openGroup(inspector: Locator, name: string) {
  const summary = inspector
    .locator('.metric-group > summary')
    .filter({ has: inspector.page().getByText(name, { exact: true }) });
  await summary.focus();
  if ((await summary.locator('..').getAttribute('open')) === null) await summary.press('Enter');
}

async function pressAndFinishScroll(container: Locator, key: 'Home' | 'End') {
  const scroll = await container.evaluateHandle((el, key) => {
    const atTarget = () =>
      key === 'Home' ? el.scrollTop === 0 : el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
    const state = { finished: atTarget() };
    if (!state.finished) {
      function onScrollEnd() {
        if (!atTarget()) return;
        state.finished = true;
        el.removeEventListener('scrollend', onScrollEnd);
      }
      el.addEventListener('scrollend', onScrollEnd);
    }
    return state;
  }, key);
  try {
    await container.press(key);
    await expect.poll(() => scroll.evaluate(({ finished }) => finished)).toBe(true);
  } finally {
    await scroll.dispose();
  }
}

for (const [theme, width, height, de] of [
  ['dark', 1600, 1000, false],
  ['light', 1600, 1000, true],
] as const) {
  test(`Tullnerbach facts, keyboard lineage and selected edge · ${theme}`, async ({ page }) => {
    test.skip(!realAustria, 'The published Austria release is optional');
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await preserveMapPixels(page);
    await page.addInitScript((id) => localStorage.setItem('atlas4x.theme', id), theme);
    await page.goto(`/?release=at&tile=${tileKey}&benchmark`);
    if (de) await setHeaderLanguage(page, 'de');
    const inspector = page.getByRole('complementary', {
      name: de ? 'Felddetails' : 'Tile inspector',
    });
    await expect(inspector.getByRole('heading', { name: 'Tullnerbach' })).toBeVisible();
    await expect(inspector.locator('.tile-admin span[title]')).toHaveText([
      'Sankt Pölten (Land)',
      de ? 'Niederösterreich' : 'Lower Austria',
    ]);
    await expect(inspector.locator('.tile-id')).toHaveText(
      `${de ? 'Kartenfeld' : 'Map tile'} ${tileKey}`,
    );
    await expect(inspector.locator('.tile-details')).toHaveCount(0);

    await openGroup(inspector, de ? 'Bevölkerung' : 'Population');
    const population = inspector.getByRole('button', {
      name: de ? 'Methode & Quellen: Bevölkerung' : 'Method & sources: Population',
      exact: true,
    });
    await expect(population).toHaveAttribute('aria-expanded', 'false');
    const populationRow = inspector.locator('[id="metric-details-pop.total"]').locator('..');
    await expect(inspector.locator('.metric-provenance')).toHaveText(
      de ? '≈ = Modellwert' : '≈ = modelled value',
    );
    await expect(populationRow.locator('.metric-value')).toHaveText(
      de ? '≈ 6.077 Personen' : '≈ 6,077 people',
    );
    await expect(populationRow.locator('.metric-provenance')).toHaveCount(0);
    await expect(population).toHaveCSS('width', '28px');
    await expect(population).toHaveCSS('height', '28px');
    await expect(population).toHaveCSS('border-top-width', '0px');
    await page.keyboard.press('Tab');
    await expect(population).toBeFocused();
    await expect(population).toHaveCSS('outline-style', 'solid');
    await page.keyboard.press('Space');
    await expect(population).toHaveAttribute('aria-expanded', 'true');
    const lineage = inspector.locator('[id="metric-details-pop.total"]');
    await expect(lineage).toBeVisible();
    await expect(lineage).toContainText(de ? 'Österreich: 1.1.2026' : 'Austria: 1 Jan 2026');
    await expect(lineage).toContainText(de ? 'modelliert' : 'modelled');
    await expect(lineage.getByRole('link').first()).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(lineage.getByRole('link').first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(lineage.getByRole('link').first()).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
    await expect(population).toHaveAttribute('aria-expanded', 'false');
    await expect(lineage).toBeHidden();
    await expect(
      inspector.locator('[id="metric-details-built.share"]').locator('..').locator('.metric-value'),
    ).toHaveText(de ? '3,1 %' : '3.1 %');
    await expect(
      inspector.locator('[id="metric-details-built.area"]').locator('..').locator('.metric-value'),
    ).toHaveText('67 ha');
    const nonResidential = inspector.locator('[id="metric-details-built.nres.area"]').locator('..');
    await expect(nonResidential.locator('.metric-value')).toHaveText(de ? '2,0 ha' : '2.0 ha');
    const readingEnd = async (row: Locator) => {
      const { x, width } = (await row.locator('.metric-unit').boundingBox())!;
      return x + width;
    };
    expect(await readingEnd(populationRow)).toBeCloseTo(await readingEnd(nonResidential), 0);

    await openGroup(inspector, de ? 'Wirtschaft' : 'Economy');
    const densityLabel = de ? 'Arbeitsplatzdichte' : 'Workplace employment density';
    const densityRow = inspector.locator('[id="metric-details-workplace.density"]').locator('..');
    await expect(densityRow.locator('dt')).toHaveText(
      de ? 'Beschäftigte je km²' : 'Workers per km²',
    );
    await expect(densityRow.getByRole('button')).toHaveAttribute('title', new RegExp(densityLabel));
    const unemployment = inspector.getByRole('button', {
      name: de
        ? 'AEST · Abgestimmte Erwerbsstatistik'
        : 'AEST · Coordinated Labour Market Statistics',
    });
    const ams = inspector.getByRole('button', {
      name: de ? 'AMS · Arbeitsmarktservice' : 'AMS · Public Employment Service Austria',
    });
    await expect(ams).toBeVisible();
    const unemploymentDetails = inspector.locator('[id="metric-details-unemployment.aest"]');
    await expect(unemploymentDetails.locator('..').locator('dt')).toHaveText(
      de ? 'Arbeitslosenquote (AEST, 15+)' : 'Unemployment rate (AEST, 15+)',
    );
    await unemployment.press('Enter');
    await expect(unemploymentDetails).toContainText('2024-10-31');
    await expect(unemploymentDetails).toContainText(
      de ? 'Abgestimmte Erwerbsstatistik' : 'Coordinated Labour Market Statistics',
    );

    await inspector.locator('.inspector-body > .metric-group').evaluateAll((groups) => {
      for (const group of groups) (group as HTMLDetailsElement).open = true;
    });
    const terrain = inspector
      .locator('.metric-group')
      .filter({ has: page.locator('.terrain-statistics') });
    await expect(terrain.locator('[id="metric-details-terrain.class"]')).toHaveCount(0);
    await expect(terrain.locator('dt').first()).toHaveText(de ? 'Passierbarkeit' : 'Passability');
    const statistics = terrain.locator('.terrain-statistics');
    await expect(statistics).not.toHaveAttribute('open', '');
    await statistics.locator('summary').press('Enter');
    await expect(statistics.locator('dt').filter({ hasText: '< 12°' })).toHaveText(
      de ? 'Kumulativer Anteil < 12°' : 'Cumulative share < 12°',
    );
    await expect(
      inspector
        .locator('.inspector-metric-row .metric-status')
        .filter({ hasText: de ? 'Kennzahl wird geladen …' : 'Loading metric…' }),
    ).toHaveCount(0);
    const wrapped = await inspector
      .locator('.inspector-metric-row .metric-label')
      .evaluateAll((labels) =>
        labels.flatMap((label) => {
          const range = document.createRange();
          range.selectNodeContents(label);
          const rectangles = Array.from(range.getClientRects()).filter(({ width }) => width > 0);
          // Inline abbreviation buttons add boxes of their own, even on an unwrapped line.
          const commonTop = Math.max(...rectangles.map(({ top }) => top));
          const commonBottom = Math.min(...rectangles.map(({ bottom }) => bottom));
          return commonTop >= commonBottom ? [label.textContent.trim()] : [];
        }),
      );
    expect(wrapped).toEqual([]);

    const details = page.locator('.release-details-button');
    await expect(details).toHaveText(/^\s*(Ausgabe|Edition) \d+ \(\d{4}\)\s*$/);
    await details.click();
    await page.locator('.technical-edition summary').click();
    await expect(page.locator('.current-edition dd')).toHaveText(alias);
    await page.keyboard.press('Escape');
    const legend = await openLegendSigns(page);
    await expect(legend).toBeVisible();
    expect(
      await legend.evaluate((node) => node.scrollHeight - node.clientHeight),
    ).toBeLessThanOrEqual(1);
    await expect(legend.locator('.map-symbols li').last()).toBeInViewport();
    await openLayers(page);
    const tools = page.locator('.lens-bar > button, .layer-popover .layer-toggle');
    const undersized = await tools.evaluateAll((nodes) =>
      nodes
        .filter(
          (node) =>
            node.getBoundingClientRect().height < 24 ||
            parseFloat(getComputedStyle(node).fontSize) < 13,
        )
        .map((node) => node.textContent.trim()),
    );
    expect(undersized).toEqual([]);
    await page.keyboard.press('Escape');

    await expectSelectedEdge(page, theme);
    await page.evaluate(({ x, y }) => window.__atlas!.setBenchmarkView!({ x, y, zoom: 110 }), {
      x: east,
      y: north,
    });
    await expect.poll(() => page.evaluate(() => window.__atlas!.view!.zoom)).toBeGreaterThan(100);
    await chooseLens(page, de ? 'Bevölkerung' : 'Population');
    await expectSelectedEdge(page, theme);

    // A second selection keeps the work group usable and does not inherit the previous tile's disclosure.
    await population.focus();
    await population.press('Enter');
    await page.locator('.map-canvas').focus();
    await page.keyboard.press('ArrowRight');
    await expect(inspector.locator('.tile-id')).toContainText('632_648');
    await expect(population).toHaveAttribute('aria-expanded', 'false');
  });
}

test('retains the country in a neighbouring fog tile', async ({ page }) => {
  const index = JSON.parse(readFileSync(new URL('mock-0.1/tiles/index.json', releaseRoot), 'utf8'));
  const fog = index.role.findIndex((role: string, i: number) => role === 'fog' && index.country[i]);
  expect(fog).toBeGreaterThanOrEqual(0);
  await page.goto(`/?release=mock-0.1&tile=${index.q[fog]}_${index.r[fog]}`);
  const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
  const country = inspector.locator('.tile-details');
  await expect(country).toContainText('Country');
  await expect(country).toContainText(`(${index.country[fog]})`);
  await expect(inspector.locator('.inspector-head')).toHaveCSS('border-top-width', '0px');
  await expect(inspector.locator('app-tile-badge')).toHaveCSS('filter', 'none');
});

test('uses the neutral header when a full tile has no terrain classification', async ({ page }) => {
  const index = JSON.parse(readFileSync(new URL('mock-0.1/tiles/index.json', releaseRoot), 'utf8'));
  const tile = index.q.findIndex((q: number, i: number) => q === 549 && index.r[i] === 616);
  expect(index.role[tile]).toBe('full');
  const columnPath = 'tiles/terrain.class.json';
  const column = JSON.parse(readFileSync(new URL(`mock-0.1/${columnPath}`, releaseRoot), 'utf8'));
  column.values[tile] = null;
  const body = JSON.stringify(column);
  await page.route(`**/mock-0.1/${columnPath}`, (route) =>
    route.fulfill({ body, contentType: 'application/json' }),
  );
  await page.route('**/mock-0.1/manifest.json', async (route) => {
    const response = await route.fetch();
    const manifest = await response.json();
    manifest.files[columnPath] = 'sha256:' + createHash('sha256').update(body).digest('hex');
    await route.fulfill({ response, json: manifest });
  });
  await page.goto('/?release=mock-0.1&tile=549_616&lens=terrain');
  const header = page.locator('app-tile-inspector .inspector-head');
  await expect(header.locator('.active-lens-reading strong')).toHaveText('—');
  await expect(header).toHaveCSS('border-top-width', '0px');
  await expect(header.locator('app-tile-badge')).toHaveCSS('filter', 'none');
});

const bandTones = [
  ['water', '#28466b', '#b8cee5'],
  ['glacier', '#1e4967', '#add8eb'],
  ['mountains', '#594033', '#d7cac1'],
  ['hills', '#594116', '#e2d2b6'],
  ['valley', '#234e28', '#b9dfbe'],
  ['plains', '#4e4615', '#eae4ae'],
  ['grassland', '#3e4a1d', '#cce2b6'],
] as const;
const bannerScreens = process.env['ATLAS_INSP8D_SCREEN_DIR'];

for (const theme of ['dark', 'light'] as const) {
  test(`mock phone banners meet contrast and fit the Population reading · ${theme}`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript((theme) => localStorage.setItem('atlas4x.theme', theme), theme);
    const read = (path: string) =>
      JSON.parse(readFileSync(new URL(`mock-0.1/${path}`, releaseRoot), 'utf8'));
    const index = read('tiles/index.json');
    const terrain = read('tiles/terrain.class.json');
    const categories = read('metrics.json').find(({ id }: { id: string }) => id === 'terrain.class')
      .scale.categories;
    const inspector = page.locator('app-tile-inspector');
    const header = inspector.locator('.inspector-head');
    const reading = header.locator('.active-lens-reading');
    const cssHex = (value: string) =>
      hexColor(...(value.match(/\d+/g)!.map(Number) as [number, number, number]));

    for (const [code, dark, light] of bandTones) {
      await test.step(code, async () => {
        const tile = terrain.values.findIndex(
          (value: string, i: number) => value === code && index.role[i] === 'full',
        );
        expect(tile).toBeGreaterThanOrEqual(0);
        const color = categories.find((category: { code: string }) => category.code === code).color;
        await page.goto(`/?release=mock-0.1&tile=${index.q[tile]}_${index.r[tile]}&lens=terrain`);
        await expect(header).toHaveAttribute('data-terrain', code);
        await expect(header).toHaveCSS('border-top-width', '3px');
        await expect(header).toHaveCSS('border-top-color', `rgb(${rgb(color).join(', ')})`);
        await expect(reading).toHaveCSS('border-left-color', `rgb(${rgb(color).join(', ')})`);
        const tones = await header.evaluate((node) => {
          const probe = document.createElement('span');
          probe.style.color = 'var(--terrain-band)';
          node.append(probe);
          const band = getComputedStyle(probe).color;
          probe.remove();
          return {
            band,
            muted: getComputedStyle(node.querySelector('.tile-admin-status, .active-lens-label')!)
              .color,
            kicker: getComputedStyle(node.querySelector('.tile-kicker')!).color,
            ink: getComputedStyle(node.querySelector('h2')!).color,
          };
        });
        const band = cssHex(tones.band);
        expect(band).toBe(theme === 'dark' ? dark : light);
        expect(contrast(cssHex(tones.muted), band)).toBeGreaterThanOrEqual(4.6);
        expect(contrast(cssHex(tones.kicker), band)).toBeGreaterThanOrEqual(4.9);
        expect(contrast(cssHex(tones.ink), band)).toBeGreaterThanOrEqual(8);
        const open = inspector.locator('.metric-group[open] > summary');
        await expect(open).toHaveCSS('background-image', /linear-gradient/);
        await expect(open).toHaveCSS('box-shadow', /3px 0px 0px 0px/);
        if (bannerScreens) {
          await page.waitForFunction(() => window.__atlas?.ready && window.__atlas.labelIdle);
          await page.screenshot({ path: join(bannerScreens, `mock-${code}-${theme}-phone.png`) });
        }
      });
    }

    await page.goto('/?release=mock-0.1&tile=549_616&lens=population');
    await expect(header).toHaveAttribute('data-terrain', 'grassland');
    await expect(reading.locator('.active-lens-measure')).toContainText('people');
    const accent = await header.evaluate((node) =>
      getComputedStyle(node).getPropertyValue('--accent').trim(),
    );
    await expect(reading).toHaveCSS('border-left-color', `rgb(${rgb(accent).join(', ')})`);
    if (bannerScreens) {
      await page.waitForFunction(() => window.__atlas?.ready && window.__atlas.labelIdle);
      await page.screenshot({ path: join(bannerScreens, `mock-population-${theme}-phone.png`) });
    }
    await page.setViewportSize({ width: 320, height: 700 });
    expect(
      await reading.evaluate((node) => {
        const measure = node.querySelector('.active-lens-measure')!;
        const info = node.querySelector('.metric-info')!;
        return (
          measure.scrollWidth <= measure.clientWidth &&
          measure.getBoundingClientRect().right <= info.getBoundingClientRect().left
        );
      }),
    ).toBe(true);
  });
}

test('keeps phone readings on one line with 44px information buttons', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?release=mock-0.1&tile=549_616');
  const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
  await openGroup(inspector, 'Population');
  const population = inspector.locator('[id="metric-details-pop.total"]').locator('..');
  const info = population.locator('.metric-info');
  await expect(info).toHaveCSS('width', '44px');
  await expect(info).toHaveCSS('height', '44px');
  await expect(population.locator('.metric-value')).toHaveCSS('white-space', 'nowrap');
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
]) {
  const { width, height } = viewport;
  test.describe(`Wien phone sheet · ${width}×${height}`, () => {
    test.use({ viewport, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

    test('reveals the tapped tile and scrolls the complete inspector', async ({ page }) => {
      test.skip(!realAustria, 'Requires the published Austria release');
      const [x, y] = center(633, 648);
      const zoom = 60;
      const targetY = Math.round(height * 0.6);
      const view = [x, y + ((targetY - height / 2) * WIDTH) / zoom, zoom].join(',');
      await page.goto(`/?release=at&lang=de&lens=terrain&benchmark&view=${view}`);
      await page.waitForFunction(() => window.__atlas?.ready && window.__atlas.labelIdle);

      const map = page.locator('.map-space');
      const zoomRow = map.locator('.map-tools');
      const legendRow = map.locator('.legend');
      const overview = await map.boundingBox();
      // Tap open ground within the hex, clear of the neighbouring place label.
      const camera = (await page.evaluate(() => window.__atlas?.view))!;
      const tapX = width / 2 + ((x - camera.x) * zoom) / WIDTH - 12;
      const tapY = height / 2 - ((y - camera.y) * zoom) / WIDTH - 22;
      await page.touchscreen.tap(tapX, tapY);
      const sheet = page.getByRole('complementary', { name: 'Felddetails' });
      await expect(sheet.locator('.tile-id')).toHaveText('Kartenfeld 633_648');
      const sheetBox = (await sheet.boundingBox())!;
      expect(sheetBox.y).toBeLessThanOrEqual(height * 0.35);
      await expect(async () => {
        const camera = (await page.evaluate(() => window.__atlas?.view))!;
        const strip = (await map.boundingBox())!;
        const scale = camera.zoom / WIDTH;
        const cx = width / 2 + (x - camera.x) * scale;
        const cy = height / 2 - (y - camera.y) * scale;
        expect(camera.zoom).toBe(zoom);
        expect(cx - zoom / 2).toBeGreaterThanOrEqual(strip.x);
        expect(cx + zoom / 2).toBeLessThanOrEqual(strip.x + strip.width);
        const [zoomBox, legendBox] = await Promise.all([
          zoomRow.boundingBox(),
          legendRow.boundingBox(),
        ]);
        expect(cy - RADIUS * scale).toBeGreaterThanOrEqual(
          Math.max(zoomBox!.y + zoomBox!.height, legendBox!.y + legendBox!.height),
        );
        expect(cy + RADIUS * scale).toBeLessThan(sheetBox.y);
        expect(strip.y + strip.height).toBeLessThan(sheetBox.y);
      }).toPass({ timeout: 5000 });

      const header = sheet.locator('.inspector-head');
      const body = sheet.locator('.inspector-body');
      await expect(header.getByRole('heading', { name: 'Wien' })).toBeInViewport({ ratio: 1 });
      await expect(header.locator('.active-lens-reading')).toBeInViewport({ ratio: 1 });
      const actions = header.locator('.tile-actions button');
      await expect(actions).toHaveCount(2);
      for (const action of await actions.all()) await expect(action).toBeInViewport({ ratio: 1 });
      await expect(sheet).toHaveCSS('overflow-y', 'auto');
      for (const section of [header, body, sheet.locator('app-tile-inspector')]) {
        await expect(section).toHaveCSS('overflow-y', 'visible');
      }

      const rows = body.locator('.metric-group > summary');
      await expect(rows).toHaveCount(7);
      await expect(rows.getByText('GHSL-Bevölkerungsmodell', { exact: true })).toHaveCount(0);
      await expect(body.locator('.metric-group[open] > summary')).toHaveText(/Gelände/);
      const scrollTop = () => sheet.evaluate((el) => el.scrollTop);
      const headerTop = (await header.boundingBox())!.y;
      await page.mouse.move(width / 2, headerTop + 20);
      await page.mouse.wheel(0, 400);
      await expect.poll(scrollTop).toBeGreaterThan(0);
      expect((await header.boundingBox())!.y).toBeCloseTo(headerTop - (await scrollTop()), 0);
      for (const row of await rows.all()) {
        await row.scrollIntoViewIfNeeded();
        await expect(row).toBeInViewport({ ratio: 0.98 });
      }
      // Wait for Chromium to finish Home before sending End.
      await pressAndFinishScroll(sheet, 'Home');
      await expect(sheet).toBeFocused();
      await expect.poll(scrollTop).toBe(0);
      await sheet.press('End');
      await expect
        .poll(() => sheet.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
        .toBeLessThanOrEqual(1);
      await page.locator('.map-canvas').press('ArrowRight');
      await expect(sheet.locator('.tile-id')).toHaveText('Kartenfeld 634_648');
      await expect.poll(scrollTop).toBeLessThanOrEqual(4);
      await expect(header.getByRole('heading', { name: 'Wien' })).toBeInViewport({ ratio: 1 });
      await header.getByRole('button', { name: 'Felddetails schließen' }).tap();
      await expect(sheet).toBeHidden();
      await expect.poll(() => map.boundingBox()).toEqual(overview);
      await page.getByRole('button', { name: 'Vergrößern' }).click({ trial: true });
      const legend = legendDisclosure(page);
      await legend.tap();
      await expect(legend).toHaveAttribute('aria-expanded', 'true');
    });
  });
}

test.describe('close zoom on the phone sheet', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });

  test('keeps the selected tile centre clear when the hex exceeds the strip height', async ({
    page,
  }) => {
    test.skip(!realAustria, 'Requires the published Austria release');
    const [x, y] = center(633, 648);
    const zoom = 100;
    await page.goto(`/?release=at&lang=de&benchmark&view=${x},${y + 5000},${zoom}`);
    await page.waitForFunction(() => window.__atlas?.ready && window.__atlas.labelIdle);
    const tilePoint = () =>
      page.evaluate(
        ({ x, y, tileWidth }) => {
          const view = window.__atlas!.view!;
          return {
            x: innerWidth / 2 + ((x - view.x) * view.zoom) / tileWidth,
            y: innerHeight / 2 - ((y - view.y) * view.zoom) / tileWidth,
          };
        },
        { x, y, tileWidth: WIDTH },
      );
    const before = await tilePoint();
    await page.touchscreen.tap(before.x - 12, before.y - 22);
    const sheet = page.getByRole('complementary', { name: 'Felddetails' });
    await expect(sheet.locator('.tile-id')).toHaveText('Kartenfeld 633_648');
    await expect(async () => {
      const { x, y } = await tilePoint();
      expect(y).toBeLessThan((await sheet.boundingBox())!.y);
      expect(await page.evaluate(() => window.__atlas?.view?.zoom)).toBe(zoom);
      expect(
        await page.evaluate(
          ({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.map-canvas'),
          {
            x,
            y,
          },
        ),
      ).toBe(true);
    }).toPass({ timeout: 5000 });
  });
});

const sidebarScreens =
  process.env['ATLAS_POLISH_B_SCREEN_DIR'] ?? process.env['ATLAS_SIDEBAR_SCREEN_DIR'];
const scenarios = [
  [1600, 1000, 'dark', 'de'],
  [1600, 1000, 'light', 'en'],
  [390, 844, 'dark', 'de'],
] as const;
for (const [width, height, theme, language] of scenarios) {
  test(`Tullnerbach inspector hierarchy · ${width} ${theme} ${language}`, async ({ page }) => {
    test.skip(!realAustria, 'Requires the published Austria release');
    if (sidebarScreens) test.setTimeout(60_000);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript((id) => localStorage.setItem('atlas4x.theme', id), theme);
    const de = language === 'de';
    await page.goto(`/?release=at&tile=${tileKey}&lens=terrain`);
    if (de) await setHeaderLanguage(page, 'de');
    const inspector = page.getByRole('complementary', {
      name: de ? 'Felddetails' : 'Tile inspector',
    });
    const body = inspector.locator('.inspector-body');
    await expect(inspector.getByRole('heading', { name: 'Tullnerbach' })).toBeVisible();
    const terrain = body.locator('.metric-group').filter({
      has: page.getByText(de ? 'Gelände' : 'Terrain', {
        exact: true,
      }),
    });
    const terrainSummary = terrain.locator(':scope > summary');
    await expect(inspector.locator('.tile-id')).toHaveText(
      (de ? 'Kartenfeld ' : 'Map tile ') + tileKey,
    );
    const context = inspector.locator('#inspector-municipality');
    await expect(context).toContainText(de ? 'Marktgemeinde' : 'Market town');
    await expect(context).toContainText('Sankt Pölten (Land)');
    await expect(context).not.toContainText('Tullnerbach');
    const suffix = `${width}-${theme}-${language}.png`;
    if (sidebarScreens) {
      await expect
        .poll(
          () =>
            page.evaluate(
              () =>
                window.__atlas?.lineIdle &&
                window.__atlas.labelIdle &&
                window.__atlas.landmarkAtlases.length > 0,
            ),
          { timeout: 20_000 },
        )
        .toBe(true);
      await page.locator('.map-canvas').evaluate((node: HTMLElement) => node.blur());
      await page.screenshot({ path: join(sidebarScreens, 'inspector-' + suffix), scale: 'css' });
    }
    await expect(terrain).toHaveAttribute('open', '');
    await expect(inspector.locator('.active-lens-reading strong')).toHaveText(
      de ? 'Hügelland' : 'Hills',
    );
    await expect(terrain.locator('[id="metric-details-terrain.class"]')).toHaveCount(0);
    const reading = inspector.locator('.active-lens-reading');
    await expect(reading).toBeInViewport({ ratio: 1 });
    await expect(reading.locator('.metric-info')).toBeVisible();
    const stats = terrain.locator('.terrain-statistics');
    await expect(stats).not.toHaveAttribute('open', '');
    const statsSummary = stats.locator('summary');
    await statsSummary.click();
    await expect(stats.locator('.metric-number').first()).toBeVisible();
    await statsSummary.evaluate((node) => node.scrollIntoView({ block: 'start' }));
    await expect(statsSummary).toHaveCSS('position', 'static');
    expect((await statsSummary.boundingBox())!.x).toBeGreaterThan(
      (await terrainSummary.boundingBox())!.x,
    );
    await expect(statsSummary).toBeInViewport({ ratio: 1 });
    await expect(stats.locator('.metric-row').first()).toBeInViewport({ ratio: 1 });
    if (width > 640) await expect(reading).toBeInViewport({ ratio: 1 });
    if (sidebarScreens) {
      await statsSummary.evaluate((node: HTMLElement) => node.blur());
      await page.screenshot({
        path: join(sidebarScreens, 'inspector-scrolled-' + suffix),
        scale: 'css',
      });
    }
  });
}

for (const [width, height, theme, language] of scenarios) {
  test.describe(`Mauerbach inspector · ${width} ${theme} ${language}`, () => {
    test.use({
      viewport: { width, height },
      locale: language === 'de' ? 'de-AT' : 'en-GB',
      isMobile: width === 390,
      hasTouch: width === 390,
      reducedMotion: 'reduce',
    });

    test('explains the first exact zero and scrolls the facts', async ({ page }) => {
      test.skip(!realAustria, 'Requires the published Austria release');
      if (sidebarScreens) test.setTimeout(60_000);
      const de = language === 'de';
      await page.addInitScript((id) => localStorage.setItem('atlas4x.theme', id), theme);
      await page.goto('/?release=at&tile=631_650&lens=population');
      const inspector = page.getByRole('complementary', {
        name: de ? 'Felddetails' : 'Tile inspector',
      });
      const header = inspector.locator('.inspector-head');
      const body = inspector.locator('.inspector-body');
      await expect(header.getByRole('heading', { name: 'Mauerbach' })).toBeVisible();
      await expect(header.locator('.tile-id')).toContainText('631_650');
      await expect(header.locator('.active-lens-reading')).toContainText(
        de ? '≈ 1.367 Personen' : '≈ 1,367 people',
      );
      const reach = header.getByRole('button', {
        name: de ? 'Bewegungsreichweite' : 'Movement range',
      });
      await expect(reach).toBeVisible();
      const econ = inspector.locator('.metric-group').filter({
        has: page.getByText(de ? 'Wirtschaft' : 'Economy', { exact: true }),
      });
      await openGroup(inspector, de ? 'Wirtschaft' : 'Economy');
      await expect(econ.locator('.metric-zero-reason')).toHaveCount(1);
      const gdp = econ.locator('[id="metric-details-gdp.total"]').locator('..');
      await expect(gdp.locator('.metric-value')).toHaveText(de ? '0 Mio. €' : '0 million EUR');
      await expect(gdp.locator('dt > .metric-zero-reason')).toHaveText(
        de ? 'keine Nichtwohnfläche im Kartenfeld' : 'no non-residential floor area in this tile',
      );
      await expect(
        econ
          .locator('[id="metric-details-workplace.total"]')
          .locator('..')
          .locator('.metric-number'),
      ).toHaveText('0');
      for (const id of ['workplace.density', 'built.nres.area']) {
        await expect(
          inspector.locator(`[id="metric-details-${id}"]`).locator('..').locator('.metric-number'),
        ).toHaveText('0');
      }
      await gdp.getByRole('button').click();
      await expect(gdp.locator('.metric-more')).toContainText(
        de ? 'Beschäftigten am Arbeitsort' : 'workplace employment',
      );
      await gdp.getByRole('button').click();

      await inspector.locator('.inspector-body > .metric-group').evaluateAll((groups) => {
        for (const group of groups) (group as HTMLDetailsElement).open = true;
      });
      await expect(
        inspector
          .locator('[id="metric-details-tourism.summer.nights"]')
          .locator('..')
          .locator('dt'),
      ).toHaveText(de ? 'Nächtigungen · Sommer' : 'Summer overnight stays');
      const loading = de ? 'Kennzahl wird geladen …' : 'Loading metric…';
      await expect(
        inspector.getByText(`— ${loading}`, { exact: true }).filter({ visible: true }),
      ).toHaveCount(0);
      const readings = inspector.locator('.inspector-metric-row:visible .metric-reading');
      expect(await readings.count()).toBeGreaterThan(0);
      expect(
        await readings.evaluateAll((cells) =>
          cells
            .filter(
              (cell) =>
                !cell.querySelector('.metric-number')?.textContent.trim() &&
                !cell.querySelector('.metric-status')?.textContent.trim().startsWith('—'),
            )
            .map((cell) => cell.previousElementSibling?.textContent?.trim()),
        ),
      ).toEqual([]);
      const home = (await header.boundingBox())!;
      const scrollContainer = width <= 640 ? inspector : body;
      await pressAndFinishScroll(scrollContainer, 'End');
      const scrollTop = () => scrollContainer.evaluate((node) => node.scrollTop);
      await expect.poll(scrollTop).toBeGreaterThan(0);
      const cue = inspector.locator('.inspector-scroll-cue');
      await expect(cue).toBeHidden();
      if (width <= 640) {
        expect((await header.boundingBox())!.y).toBeLessThan(home.y);
      } else {
        expect((await header.boundingBox())!.y).toBeCloseTo(home.y, 0);
        await expect(reach).toBeInViewport({ ratio: 1 });
        await expect(header.locator('.inspector-close')).toBeInViewport({ ratio: 1 });
      }

      await scrollContainer.press('Home');
      await expect.poll(scrollTop).toBe(0);
      if (width > 640) await expect(cue).toBeVisible();
      if (!sidebarScreens) return;
      await chooseLens(page, de ? 'Gelände' : 'Terrain');
      await expect(header.locator('.active-lens-reading strong')).toHaveText(
        de ? 'Hügelland' : 'Hills',
      );
      await econ.locator('summary').evaluate((node) => node.scrollIntoView({ block: 'start' }));
      await expect
        .poll(() => page.evaluate(() => window.__atlas?.lineIdle && window.__atlas.labelIdle), {
          timeout: 20_000,
        })
        .toBe(true);
      await page.screenshot({
        path: join(sidebarScreens, `inspector-zero-${width}-${theme}-${language}.png`),
        scale: 'css',
      });
    });

    test('displays four non-zero readings on Mauerbach', async ({ page }) => {
      test.skip(!realAustria, 'Requires the published Austria release');
      const de = language === 'de';
      const { q, r } = JSON.parse(
        readFileSync(new URL(encodeURIComponent(alias) + '/tiles/index.json', releaseRoot), 'utf8'),
      ) as { q: number[]; r: number[] };
      const index = q.findIndex((column, i) => column === 631 && r[i] === 650);
      expect(index).toBeGreaterThanOrEqual(0);

      // The installed release has exact zeroes here. Supply fractional values only to this page.
      const readings = [
        ['gdp.total', 1.2e-16, de ? '< 1 €' : '< €1'],
        ['workplace.total', 0.35, de ? '< 1 Person' : '< 1 person'],
        ['workplace.density', 1.2e-10, de ? '< 0,1 Personen/km²' : '< 0.1 people/km²'],
        ['built.nres.area', 1.2e-10, '< 1 m²'],
      ] as const;
      for (const [id, value] of readings) {
        await page.route(`**/tiles/${id}.json`, async (route) => {
          const response = await route.fetch();
          const column: MetricData = await response.json();
          column.values[index] = value;
          await route.fulfill({ response, json: column });
        });
      }
      await page.goto(`/?release=at&tile=631_650&lang=${language}&lens=population`);
      const inspector = page.getByRole('complementary', {
        name: de ? 'Felddetails' : 'Tile inspector',
      });
      await expect(inspector.getByRole('heading', { name: 'Mauerbach' })).toBeVisible();
      await openGroup(inspector, de ? 'Wirtschaft' : 'Economy');
      for (const [id, , expected] of readings) {
        const row = inspector.locator(`[id="metric-details-${id}"]`).locator('..');
        await expect(row.locator('.metric-value')).toHaveText(expected);
        await expect(row.locator('.metric-zero-reason')).toHaveCount(0);
      }
    });
  });
}

test('distinguishes a small allocated count from a missing reading', async ({ page }) => {
  test.skip(!realAustria, 'Requires the published Austria release');
  await page.goto('/?release=at&tile=635_602');
  const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
  await openGroup(inspector, 'Economy');
  const employment = inspector.locator('[id="metric-details-workplace.total"]').locator('..');
  await expect(employment.locator('.metric-value')).toHaveText('< 1 person');

  await page.goto('/?release=at&tile=643_614&lens=tourism-summer-nights');
  await expect(inspector.locator('.active-lens-reading strong')).toHaveText('—');
  await expect(inspector.locator('.active-lens-reading small')).toContainText('no data');
  await openGroup(inspector, 'Culture & tourism');
  const summer = inspector.locator('[id="metric-details-tourism.summer.nights"]').locator('..');
  await expect(summer.locator('.metric-status')).toHaveText('— no data');
});

for (const [language, width, height] of [
  ['en', 1440, 900],
  ['de', 390, 844],
] as const) {
  test.describe(`Vienna inspector scope and disclosures · ${language}`, () => {
    const de = language === 'de';
    test.use({
      viewport: { width, height },
      locale: de ? 'de-AT' : 'en-GB',
      isMobile: de,
      hasTouch: de,
      reducedMotion: 'reduce',
    });

    test('puts the tile reading first and keeps exact values and heritage accessible', async ({
      page,
    }) => {
      test.skip(!realAustria, 'Requires the published Austria release');
      await page.goto('/?release=at&tile=634_649&lens=population');
      const inspector = page.locator('app-tile-inspector');
      const header = inspector.locator('.inspector-head');
      await expect(header.getByRole('heading')).toHaveText(de ? 'Wien' : 'Vienna');
      await expect(header.locator('.tile-id')).toHaveText(
        de ? 'Kartenfeld 634_649' : 'Map tile 634_649',
      );
      await expect(header.locator('.tile-admin')).toHaveText(
        de ? 'Statutarstadt' : 'Statutory city',
      );
      await expect(inspector.locator('.inspector-body')).toHaveAccessibleName(
        de ? 'Kartenfeld 634_649 Wien Statutarstadt' : 'Map tile 634_649 Vienna Statutory city',
      );
      await expect(header.locator('.tile-admin-status')).toHaveText(
        de ? 'Statutarstadt' : 'Statutory city',
      );
      const badge = header.locator('app-tile-badge');
      await expect(badge).toHaveAttribute('aria-hidden', 'true');
      await expect(badge).toHaveCSS('width', de ? '50px' : '64px');
      await expect(badge).toHaveCSS('height', de ? '57px' : '74px');
      await expect(badge).toHaveCSS('filter', /drop-shadow/);
      await expect(badge.locator('.tile-badge-rim')).toHaveCSS(
        'background-image',
        /linear-gradient/,
      );
      await expect
        .poll(() =>
          badge.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
            const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
            return pixels.data.some((value, index) => index % 4 === 3 && value > 0);
          }),
        )
        .toBe(true);
      const reading = header.locator('.active-lens-reading');
      await expect(reading).toContainText(
        de ? '≈ 343.171 Personen in diesem Kartenfeld' : '≈ 343,171 people in this tile',
      );
      const profile = header.getByRole('button', {
        name: de ? 'Stadtprofil Wien' : 'Vienna city profile',
      });
      const reach = header.getByRole('button', {
        name: de ? 'Bewegungsreichweite' : 'Movement range',
      });
      await expect(reach).toBeVisible();
      const [readingBox, profileBox, reachBox] = await Promise.all([
        reading.boundingBox(),
        profile.boundingBox(),
        reach.boundingBox(),
      ]);
      expect(readingBox!.y).toBeLessThan(profileBox!.y);
      expect(profileBox!.y).toBeCloseTo(reachBox!.y, 0);
      expect(profileBox!.width).toBeCloseTo(reachBox!.width, 0);
      expect(profileBox!.height).toBeGreaterThanOrEqual(36);
      await expect(profile).toHaveText(de ? 'Stadtprofil' : 'City profile');
      await expect(reach).toHaveText(de ? 'Bewegungsreichweite' : 'Movement range');

      const population = inspector.locator('.metric-group').filter({
        has: page.getByText(de ? 'Bevölkerung' : 'Population', {
          exact: true,
        }),
      });
      await expect(population).toHaveAttribute('open', '');
      await expect(population.locator('[id="metric-details-pop.total"]')).toHaveCount(0);
      await reading.locator('.metric-info').press('Enter');
      await expect(header.locator('[id="metric-details-pop.total"]')).toContainText(
        de ? '343.171,1 Personen' : '343,171.1 people',
      );
      await reading.locator('.metric-info').press('Enter');
      await expect(inspector.locator('.metric-provenance')).toHaveCount(1);

      const heritage = inspector.locator('app-wonder-card').filter({
        has: page.getByRole('heading', {
          name: de ? 'Historisches Zentrum von Wien' : 'Historic Centre of Vienna',
        }),
      });
      await expect(heritage.locator('.tile-card-kind')).toHaveText(
        de ? 'Welterbe' : 'World Heritage',
      );
      const [titleBox, badgeBox] = await Promise.all([
        heritage.getByRole('heading').boundingBox(),
        heritage.locator('.tile-card-kind').boundingBox(),
      ]);
      expect(badgeBox!.y).toBeLessThan(titleBox!.y + titleBox!.height);
      const resolution = heritage.getByText(de ? 'Eintragstyp' : 'Entry type', { exact: true });
      await expect(resolution).toBeHidden();
      const heritageSummary = heritage.locator('summary');
      const heritageChevron = heritageSummary.locator('app-disclosure-chevron');
      await expect(heritageChevron).toHaveAttribute('aria-hidden', 'true');
      await heritageSummary.press('Enter');
      await expect(heritageChevron).toHaveCSS('rotate', '180deg');
      await expect(resolution).toBeVisible();
      await expect(heritage.getByRole('link', { name: 'UNESCO', exact: true })).toBeVisible();

      const economyName = de ? 'Wirtschaft' : 'Economy';
      const economy = inspector.locator('.metric-group').filter({
        has: page.getByText(economyName, { exact: true }),
      });
      const economySummary = economy.locator('summary');
      await expect(economySummary.locator('.metric-preview')).toHaveText(
        de ? ', ≈ 7,2 Mrd. €' : ', ≈ €7.2bn',
      );
      expect((await economySummary.boundingBox())!.height).toBeCloseTo(de ? 44 : 40, 0);
      const economyChevron = economySummary.locator('app-disclosure-chevron');
      await expect(economyChevron).toHaveCSS('transition-duration', '0s');
      await openGroup(inspector, economyName);
      await expect(economySummary.locator('.metric-preview')).toBeHidden();
      await expect(economyChevron).toHaveCSS('rotate', '180deg');
      const gdp = economy.locator('[id="metric-details-gdp.total"]').locator('..');
      await expect(gdp.locator('.metric-value')).toHaveText(de ? '≈ 7,2 Mrd. €' : '≈ €7.2bn');
      await gdp.locator('.metric-info').press('Enter');
      await expect(gdp.locator('.metric-more')).toContainText(
        de ? '7.204,41 Mio. €' : '7,204.41 million EUR',
      );

      const amsLabel = de ? 'AMS · Arbeitsmarktservice' : 'AMS · Public Employment Service Austria';
      const abbreviation = economy.getByRole('button', { name: amsLabel });
      if (de) await abbreviation.tap();
      else await abbreviation.press('Space');
      await expect(abbreviation).toHaveAttribute('aria-expanded', 'true');
      await expect(economy.locator('[id="metric-details-unemployment.ams"]')).toContainText(
        amsLabel,
      );

      await page.locator('.map-canvas').focus();
      await page.keyboard.press('ArrowRight');
      await expect(header.locator('.tile-id')).toContainText('635_649');
      await expect(economy).toHaveAttribute('open', '');
      await expect(abbreviation).toHaveAttribute('aria-expanded', 'false');

      await chooseLens(page, de ? 'Gelände' : 'Terrain');
      await expect(
        inspector.locator('.metric-group[open] > summary').filter({
          hasText: de ? 'Gelände' : 'Terrain',
        }),
      ).toBeVisible();
      await expect(population.locator('.metric-preview')).toContainText('≈');
      await expect(economy).toHaveAttribute('open', '');
    });

    test('shows one terrain reading, explains the valley floor and aligns shares', async ({
      page,
    }) => {
      test.skip(!realAustria, 'Requires the published Austria release');
      await page.goto('/?release=at&tile=633_647&lens=terrain');
      const inspector = page.locator('app-tile-inspector');
      const reading = inspector.locator('.active-lens-reading');
      await expect(inspector.locator('h2')).toHaveText(de ? 'Wien' : 'Vienna');
      await expect(inspector.locator('.tile-profile')).toHaveAccessibleName(
        de ? 'Stadtprofil Wien' : 'Vienna city profile',
      );
      await expect(reading.locator('strong')).toHaveText(de ? 'Hügelland' : 'Hills');

      const terrain = inspector.locator('.metric-group').filter({
        has: page.getByText(de ? 'Gelände' : 'Terrain', {
          exact: true,
        }),
      });
      await expect(terrain).toHaveAttribute('open', '');
      await expect(terrain.locator('[id="metric-details-terrain.class"]')).toHaveCount(0);
      const row = (id: string) => inspector.locator(`[id="metric-details-${id}"]`).locator('..');
      const glacier = row('glacier.share');
      const water = row('water.share');
      const forest = row('forest.share');
      await expect(glacier.locator('.metric-value')).toHaveText('0 %');
      await expect(water.locator('.metric-value')).toHaveText(de ? '0,05 %' : '0.05 %');
      await expect(forest.locator('.metric-value')).toHaveText(de ? '72,8 %' : '72.8 %');
      const numberRight = async (metric: Locator) => {
        const { x, width } = (await metric.locator('.metric-number').boundingBox())!;
        return x + width;
      };
      expect(await numberRight(glacier)).toBeCloseTo(await numberRight(water), 0);
      expect(await numberRight(glacier)).toBeCloseTo(await numberRight(forest), 0);
      expect(await numberRight(row('terrain.passable'))).toBeCloseTo(await numberRight(forest), 0);
      expect((await glacier.boundingBox())!.height).toBeCloseTo(
        (await water.boundingBox())!.height,
        0,
      );
      const gapAfter = (metric: Locator) =>
        metric.evaluate((node) => {
          const next = node.nextElementSibling!.getBoundingClientRect();
          return next.top - node.getBoundingClientRect().bottom;
        });
      expect(await gapAfter(glacier)).toBeCloseTo(await gapAfter(water), 0);

      const expectUnderLabel = async (metric: Locator) => {
        const note = metric.locator('dt > .metric-zero-reason');
        await expect(note).toHaveText(de ? 'kein Anteil im Kartenfeld' : 'none in this tile');
        await expect(note).toHaveCSS('font-size', '12px');
        await expect(note).toHaveCSS('font-weight', '400');
        expect(
          await note.evaluate(
            (node) => getComputedStyle(node).color === getComputedStyle(node.closest('dt')!).color,
          ),
        ).toBe(true);
        const [labelBox, noteBox, numberBox] = await Promise.all([
          metric.locator('.metric-label').boundingBox(),
          note.boundingBox(),
          metric.locator('.metric-number').boundingBox(),
        ]);
        expect(noteBox!.x).toBeCloseTo(labelBox!.x, 0);
        expect(Math.abs(noteBox!.y - (labelBox!.y + labelBox!.height))).toBeLessThan(4);
        expect(Math.abs(numberBox!.y - labelBox!.y)).toBeLessThan(4);
      };
      await expectUnderLabel(glacier);

      const terrainInfo = reading.locator('.metric-info');
      const terrainDetails = inspector.locator('[id="metric-details-terrain.class"]');
      const valleyDetails = terrain.locator('[id="metric-details-lowland.share"]');
      const explanation = de ? 'das Talbodenmodell schätzt' : 'the valley-floor model estimates';
      await terrainInfo.press('Enter');
      await expect(terrainDetails).toContainText(explanation);
      await expect(terrainDetails).toContainText(
        de ? 'Anteile können sich überlappen' : 'Shares can overlap',
      );
      await expect(terrainDetails).toBeVisible();
      await terrainInfo.press('Enter');
      await valleyDetails.locator('..').locator('.metric-info').press('Enter');
      await expect(valleyDetails).toContainText(explanation);
      await expect(valleyDetails).toBeVisible();

      await openGroup(inspector, de ? 'Klima & Natur' : 'Climate & nature');
      const park = row('protected.nationalpark');
      await expect(park.locator('.metric-value')).toHaveText('0 %');
      await expectUnderLabel(park);
    });
  });
}

test('keeps the GHSL comparison in population method details and explains neighbour coverage', async ({
  page,
}) => {
  test.skip(!realAustria, 'Requires the published Austria release');
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto('/?release=at&lang=de&tile=572_609&lens=population');
  const inspector = page.locator('app-tile-inspector');
  await expect(inspector.locator('.active-lens-reading')).toContainText('in diesem Kartenfeld');
  await expect(inspector.locator('.active-lens-measure')).toContainText('≈');
  await expect(inspector.getByText('Vergleich: GHSL-Modell', { exact: false })).toHaveCount(0);
  await inspector.locator('.active-lens-reading .metric-info').press('Enter');
  const method = inspector.locator('[id="metric-details-pop.total"]');
  await expect(method).toContainText('direkt aus dem Raster');
  const comparison = method.locator('.population-comparison');
  await expect(comparison.locator('summary')).toHaveText(
    /^Vergleich: GHSL-Modell · ≈ [\d.]+ Personen$/u,
    { useInnerText: true },
  );
  await expect(comparison).not.toHaveAttribute('open');
  await page.goto('/?release=at&lang=de&tile=586_634&lens=population');
  await expect(inspector.getByRole('heading', { level: 2 })).toHaveText(
    'Deutschland · Nachbargebiet',
  );
  await expect(inspector.locator('.inspector-head > .coverage-note')).toContainText(
    'außerhalb der vollständigen Datenabdeckung',
  );
  await expect(inspector.locator('.active-lens-reading .coverage-note')).toContainText(
    'Modellwert',
  );
  await inspector.locator('.active-lens-reading .metric-info').press('Enter');
  await expect(inspector.locator('[id="metric-details-pop.total"]')).toContainText(
    'flächengewichteten Zensusraster',
  );
  await expect(inspector.getByRole('heading', { name: 'Geografische Einordnung' })).toBeVisible();
});
