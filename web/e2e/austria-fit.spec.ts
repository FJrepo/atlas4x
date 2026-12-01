import { setHeaderLanguage } from './masthead';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type {} from '../src/app/app';
import { center, RADIUS, vertices, WIDTH } from '../src/app/core/grid/grid';
import type { CountryShares, Manifest, TileIndex } from '../src/app/core/release/release';
import { fogTiles } from '../src/app/core/release/tile-coverage';
import { coverageBounds, fitHexes, mapFit } from '../src/app/map/map-fit';
import type { MapView } from '../src/app/map/map-renderer';
import { chooseLens, legendDisclosure, openLegendSigns } from './legend';

const releases = new URL('../../data/releases/', import.meta.url);
const read = <T>(path: string, base = releases): T =>
  JSON.parse(readFileSync(new URL(path, base), 'utf8'));
const aliasFile = new URL('aliases.json', releases);
const alias = existsSync(aliasFile)
  ? read<Record<string, string>>('aliases.json')['at']
  : undefined;
const directory = new URL(`${alias}/`, releases);
const available = existsSync(new URL('manifest.json', directory));

for (const [width, height] of [
  [2000, 1071],
  [1600, 1000],
  [1440, 900],
  [1280, 800],
]) {
  test(`German Terrain fit with Eschenau and the legend · ${width}×${height}`, async ({ page }) => {
    test.skip(!available, 'The published Austria release is optional');
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => localStorage.setItem('atlas4x.language', 'de'));
    if (width === 1440) await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/?release=at&lens=terrain&tile=625_644');

    const manifest = read<Manifest>('manifest.json', directory);
    const tiles = read<Pick<TileIndex, 'count' | 'role'> & { q: number[]; r: number[] }>(
      'tiles/index.json',
      directory,
    );
    const shares = read<CountryShares>('tiles/country-shares.json', directory);
    const fog = fogTiles(tiles, manifest.countries, shares);
    const grid = { q: Int32Array.from(tiles.q), r: Int32Array.from(tiles.r) };
    const bounds = coverageBounds(grid, fog)!;
    const hexes = fitHexes(grid, fog, bounds);
    const [west, south, east, north] = bounds;
    const worldWidth = (east - west) / WIDTH;
    const worldHeight = (north - south) / WIDTH;
    const legend = legendDisclosure(page);
    const panel = page.locator('#atlas-inspector');
    const checkFit = () =>
      expect(async () => {
        const { view, idle, rectangles } = await page.evaluate(() => ({
          view: window.__atlas?.view,
          idle: window.__atlas?.labelIdle,
          rectangles: [
            ...document.querySelectorAll('.map-space, .map-space :is(.legend, .compass-rose)'),
          ]
            .map((node) => node.getBoundingClientRect().toJSON())
            .filter(({ width, height }) => width > 0 && height > 0),
        }));
        expect(idle).toBe(true);
        expect(view).toBeDefined();
        const [area, ...overlays] = rectangles;
        const fit = mapFit(area, overlays, worldWidth, worldHeight, hexes);
        const { x, y, zoom } = view!;
        expect(zoom).toBeCloseTo(fit.zoom, 5);
        const centerX = width / 2 + (((west + east) / 2 - x) * zoom) / WIDTH;
        const centerY = height / 2 - (((south + north) / 2 - y) * zoom) / WIDTH;
        expect(Math.abs(2 * centerX - area.left - area.right) / zoom).toBeLessThanOrEqual(1);
        expect(
          Math.abs(2 * centerY - area.top - area.bottom) / ((zoom * 1.5 * RADIUS) / WIDTH),
        ).toBeLessThanOrEqual(1);
      }).toPass({ timeout: 8_000 });

    await expect(panel.getByRole('heading', { name: 'Eschenau' })).toBeVisible();
    await expect(legend).toHaveAttribute('aria-expanded', 'true');
    const strip = page.locator('.map-space .legend');
    const { height: stripHeight } = (await strip.boundingBox())!;
    await checkFit();
    if (width === 2000) {
      const view = () => page.evaluate(() => window.__atlas!.view!);
      const overview = await view();
      const zoomIn = page.getByRole('button', { name: 'Vergrößern', exact: true });
      await zoomIn.click();
      await zoomIn.click();
      const signs = await openLegendSigns(page);
      await expect(signs.getByText('Bahn', { exact: true })).toBeVisible();
      expect((await strip.boundingBox())!.height).toBe(stripHeight);
      await page.keyboard.press('Escape');
      const detail = await view();
      await page.getByRole('button', { name: 'Gesamte Karte anzeigen' }).click();
      await page.waitForFunction(
        (detailZoom) => window.__atlas?.labelIdle && window.__atlas.view?.zoom !== detailZoom,
        detail.zoom,
      );
      expect(await view()).toEqual(overview);
    }
    await legend.click();
    await expect(legend).toHaveAttribute('aria-expanded', 'false');
    await checkFit();
    await panel.locator('.inspector-close').click();
    await expect(panel).toBeHidden();
    await checkFit();
    await legend.click();
    await expect(legend).toHaveAttribute('aria-expanded', 'true');
    await checkFit();

    if (width === 2000) {
      await page.goto('/?release=at&lens=terrain&tile=625_644');
      await checkFit();
      await panel.getByRole('button', { name: 'Gemeindeprofil Eschenau' }).click();
      const city = page.locator('#atlas-city');
      await expect(city.getByRole('heading', { name: 'Eschenau' })).toBeVisible();
      await checkFit();
      await legend.click();
      await expect(legend).toHaveAttribute('aria-expanded', 'false');
      await checkFit();
      await city.getByRole('button', { name: 'Gemeindeprofil schließen' }).click();
      await expect(city).toBeHidden();
      await checkFit();
    }
  });
}

for (const [width, height] of [
  [2000, 1100],
  [1440, 900],
]) {
  test(`Austria refits when the side panel opens and closes · ${width}×${height}`, async ({
    page,
  }) => {
    test.skip(!available, 'The published Austria release is optional');
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height });
    if (width === 1440) await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/?release=at&lens=terrain&wonders=0&benchmark');

    const manifest = read<Manifest>('manifest.json', directory);
    const tiles = read<Pick<TileIndex, 'count' | 'role'> & { q: number[]; r: number[] }>(
      'tiles/index.json',
      directory,
    );
    const shares = read<CountryShares>('tiles/country-shares.json', directory);
    const bounds = coverageBounds(
      { q: Int32Array.from(tiles.q), r: Int32Array.from(tiles.r) },
      fogTiles(tiles, manifest.countries, shares),
    )!;
    const view = () => page.evaluate(() => window.__atlas!.view!);
    const settle = () =>
      expect
        .poll(() =>
          page.evaluate(async () => {
            const view = window.__atlas?.view;
            if (!view || !window.__atlas?.labelIdle) return false;
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            );
            const after = window.__atlas?.view;
            return after?.x === view.x && after.y === view.y && after.zoom === view.zoom;
          }),
        )
        .toBe(true);
    const fit = page.getByRole('button', { name: 'Show the whole map' });
    const panel = page.locator('.inspector');
    const toScreen = ([x, y]: readonly [number, number], camera: MapView) => ({
      x: width / 2 + ((x - camera.x) * camera.zoom) / WIDTH,
      y: height / 2 - ((y - camera.y) * camera.zoom) / WIDTH,
    });
    const expectFit = async (q: number, r: number) => {
      const camera = await view();
      const area = (await page.locator('.map-space').boundingBox())!;
      const drawer = (await panel.boundingBox())!;
      const northWest = toScreen([bounds[0], bounds[3]], camera);
      const southEast = toScreen([bounds[2], bounds[1]], camera);
      const left = northWest.x - area.x;
      const right = area.x + area.width - southEast.x;
      const top = northWest.y - area.y;
      const bottom = area.y + area.height - southEast.y;
      expect(Math.min(left, right, top, bottom)).toBeGreaterThanOrEqual(0);
      expect(southEast.x).toBeLessThan(drawer.x);
      expect(Math.abs(left - right)).toBeLessThanOrEqual(camera.zoom);
      expect(Math.abs(top - bottom)).toBeLessThanOrEqual((camera.zoom * 1.5 * RADIUS) / WIDTH);
      for (const point of vertices(q, r)) {
        const { x, y } = toScreen(point, camera);
        expect(x).toBeGreaterThanOrEqual(area.x);
        expect(x).toBeLessThan(drawer.x);
        expect(y).toBeGreaterThanOrEqual(area.y);
        expect(y).toBeLessThanOrEqual(area.y + area.height);
      }
      return camera;
    };

    const clickTile = async (q: number, r: number) => {
      await page.mouse.move(1, 1);
      await expect(async () => {
        const { x, y } = toScreen(center(q, r), await view());
        await page.mouse.move(x, y);
        await expect(page.locator('.map-tooltip')).toContainText(`${q}_${r}`, { timeout: 750 });
      }).toPass({ timeout: 5_000 });
      await page.mouse.down();
      await page.mouse.up();
      await expect.poll(() => page.evaluate(() => window.__atlas?.selected)).toBe(`${q}_${r}`);
      await expect(panel).toBeVisible();
    };
    const close = () =>
      panel.getByRole('button', { name: /^Close (tile inspector|municipality profile)$/ }).click();

    await settle();
    await fit.click();
    await settle();
    const closedFit = await view();
    for (const [q, r] of [
      [609, 632],
      [634, 649],
    ]) {
      await clickTile(q, r);
      await settle();
      const opened = await expectFit(q, r);
      expect(opened.zoom).toBeLessThan(closedFit.zoom);
      await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
      expect((await view()).zoom).toBeGreaterThan(opened.zoom);
      await fit.click();
      await settle();
      expect(await view()).toEqual(opened);
      await close();
      await expect(panel).toBeHidden();
      await expect.poll(view).toEqual(closedFit);
      await settle();
    }

    const zoom = closedFit.zoom * 3;
    const [x, y] = center(609, 632);
    await page.evaluate((camera) => window.__atlas!.setBenchmarkView!(camera), { x, y, zoom });
    await settle();
    const detail = await view();
    expect(detail.zoom).toBe(zoom);
    await clickTile(609, 632);
    await settle();
    expect(await view()).toEqual(detail);
    await close();
    await expect(panel).toBeHidden();
    await settle();
    expect(await view()).toEqual(detail);
  });
}

test('selecting a visible municipality from search, Cities or Explorer keeps the view', async ({
  page,
}) => {
  test.skip(!available, 'The published Austria release is optional');
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const units = read<{ id: string[]; labelTile: number[] }>(
    'explorer/municipality/units.json',
    directory,
  );
  const tile = units.labelTile[units.id.indexOf('AT:gem:2026:60101')];
  const tiles = read<{ q: number[]; r: number[] }>('tiles/index.json', directory);
  const [x, y] = center(tiles.q[tile], tiles.r[tile]);
  const view = () => page.evaluate(() => window.__atlas!.view!);
  const city = page.getByRole('complementary', { name: 'Municipality profile' });
  // Keep Graz beside the strip and clear of the future city drawer when the Explorer is open.
  await page.goto(`/?release=at&view=${x - (205 * WIDTH) / 32},${y - (150 * WIDTH) / 32},32`);
  const checkSelection = async (before: Awaited<ReturnType<typeof view>>) => {
    await expect(city.getByRole('heading', { name: 'Graz' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__atlas?.labelIdle)).toBe(true);
    expect(await view()).toEqual(before);
    await city.getByRole('button', { name: 'Close municipality profile' }).click();
    await expect(city).toBeHidden();
  };
  await expect.poll(() => page.evaluate(() => window.__atlas?.labelIdle)).toBe(true);
  const search = page.getByRole('combobox', { name: 'Search places' });
  await search.fill('Graz');
  const beforeSearch = await view();
  await page.getByRole('option', { name: /^Graz · Municipality/ }).click();
  await checkSelection(beforeSearch);

  await page.getByRole('button', { name: 'Cities', exact: true }).click();
  const cities = page.getByRole('dialog', { name: 'Cities' });
  await cities.getByRole('searchbox').fill('Graz');
  const beforeCities = await view();
  await cities.getByRole('button', { name: /^Graz / }).click();
  await checkSelection(beforeCities);

  await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Filter by name' }).fill('Graz');
  const beforeExplorer = await view();
  await page.getByRole('gridcell', { name: 'Graz', exact: true }).click();
  await checkSelection(beforeExplorer);
});

for (const [width, height] of [
  [2000, 1100],
  [1600, 1000],
  [1440, 900],
  [1280, 800],
  [390, 844],
]) {
  for (const language of ['en', 'de']) {
    test(`Austria fit and metric scale · ${language} · ${width}×${height}`, async ({ page }) => {
      test.skip(!available, 'The published Austria release is optional');
      await page.setViewportSize({ width, height });
      const manifest = read<Manifest>('manifest.json', directory);
      const tiles = read<Pick<TileIndex, 'count' | 'role'> & { q: number[]; r: number[] }>(
        'tiles/index.json',
        directory,
      );
      const shares = read<CountryShares>('tiles/country-shares.json', directory);
      const fog = fogTiles(tiles, manifest.countries, shares);
      const fullHexes = tiles.q.flatMap((q, i) => (fog[i] ? [] : [vertices(q, tiles.r[i])]));
      const isGerman = language === 'de';
      const layers = new Set<string>();
      page.on('request', (request) => {
        const path = new URL(request.url()).pathname;
        for (const layer of ['rivers', 'borders-country']) {
          if (path.endsWith(`/${layer}.json`)) layers.add(layer);
        }
      });

      await page.goto('/?release=at');
      if (isGerman) await setHeaderLanguage(page, 'de');
      await expect
        .poll(() => page.evaluate(() => window.__atlas))
        .toMatchObject({ ready: true, releaseId: alias, lineIdle: true, labelIdle: true });
      if (width > 390)
        await expect.poll(() => layers).toEqual(new Set(['rivers', 'borders-country']));
      await page
        .getByRole('button', { name: isGerman ? 'Datenstand & Ausgabe' : 'Data & edition' })
        .click();
      await expect(page.locator('.coverage-totals:visible')).toBeVisible();
      await expect(page.locator('.release-tiles:visible')).toContainText(
        isGerman ? 'Kartenfelder 8.843' : 'Map tiles 8,843',
      );
      await expect(page.locator('.coverage-totals:visible dd[title]')).toHaveText(
        isGerman ? '477,7 Mrd. €' : '€477.7 bn',
      );
      await expect(page.locator('.coverage-totals:visible dd[title]')).toHaveAttribute(
        'title',
        isGerman ? '477.673.780.000 €' : '€477,673,780,000',
      );
      await page.keyboard.press('Escape');
      await expect(
        page.getByRole('link', {
          name: isGerman ? '© OpenStreetMap-Mitwirkende' : '© OpenStreetMap contributors',
        }),
      ).toBeVisible();

      const world = coverageBounds(
        { q: Int32Array.from(tiles.q), r: Int32Array.from(tiles.r) },
        fog,
      )!;
      const toScreen = (x: number, y: number, view: { x: number; y: number; zoom: number }) => [
        width / 2 + ((x - view.x) * view.zoom) / WIDTH,
        height / 2 - ((y - view.y) * view.zoom) / WIDTH,
      ];
      const layout = () =>
        page.evaluate(() => {
          const bounds = (selector: string) =>
            [...document.querySelectorAll(selector)]
              .map((el) => el.getBoundingClientRect().toJSON())
              .filter(({ width, height }) => width > 0 && height > 0);
          return {
            view: window.__atlas!.view!,
            area: bounds('.map-space')[0],
            panels: bounds('.legend, .compass-rose, .map-tools, .bottom-bar'),
            legendOpen:
              document
                .querySelector('.dock-legend, button.legend-heading')
                ?.getAttribute('aria-expanded') === 'true',
          };
        });
      const checkFit = async () => {
        const { view, area, panels, legendOpen } = await layout();
        const [left, top] = toScreen(world[0], world[3], view);
        const [right, bottom] = toScreen(world[2], world[1], view);
        const horizontalDifference = Math.abs(left - area.left - (area.right - right));
        const verticalDifference = Math.abs(top - area.top - (area.bottom - bottom));
        expect(horizontalDifference / view.zoom).toBeLessThanOrEqual(1);
        expect(verticalDifference / ((view.zoom * 1.5 * RADIUS) / WIDTH)).toBeLessThanOrEqual(1);
        if (!legendOpen) {
          expect(
            Math.max((right - left) / area.width, (bottom - top) / area.height),
          ).toBeGreaterThan(0.9);
        }
        const offMap = fullHexes.filter((hex) => {
          const pixels = hex.map(([x, y]) => toScreen(x, y, view));
          const left = Math.min(...pixels.map(([x]) => x));
          const right = Math.max(...pixels.map(([x]) => x));
          const top = Math.min(...pixels.map(([, y]) => y));
          const bottom = Math.max(...pixels.map(([, y]) => y));
          return (
            left < area.left ||
            right > area.right ||
            top < area.top ||
            bottom > area.bottom ||
            panels.some((panel) => {
              const tolerance = 0.01;
              if (
                right <= panel.left + tolerance ||
                left >= panel.right - tolerance ||
                bottom <= panel.top + tolerance ||
                top >= panel.bottom - tolerance
              )
                return false;
              const corners = [
                [panel.left, panel.top],
                [panel.left, panel.bottom],
                [panel.right, panel.top],
                [panel.right, panel.bottom],
              ];
              // A panel can enter a hex's bounding box without touching its sloping edge.
              return pixels.every(([x, y], i) => {
                const [nextX, nextY] = pixels[(i + 1) % pixels.length];
                return corners.some(
                  ([px, py]) => (nextX - x) * (py - y) - (nextY - y) * (px - x) > tolerance,
                );
              });
            })
          );
        });
        expect(offMap).toHaveLength(0);
      };
      await expect(checkFit).toPass({ timeout: 5_000 });
      const legendToggle = legendDisclosure(page);
      const startedOpen = (await legendToggle.getAttribute('aria-expanded')) === 'true';
      await legendToggle.click();
      await expect(legendToggle).toHaveAttribute('aria-expanded', String(!startedOpen));
      await expect(checkFit).toPass({ timeout: 5_000 });
      await legendToggle.click();
      await expect(legendToggle).toHaveAttribute('aria-expanded', String(startedOpen));
      await expect(checkFit).toPass({ timeout: 5_000 });
      const output = process.env['ATLAS_W2_SCREEN_DIR'];
      if (output) {
        await expect
          .poll(() => page.evaluate(() => window.__atlas?.visibleLabels))
          .toContain('Wien');
        await page.screenshot({ path: join(output, `at-${language}-${width}x${height}.png`) });
      }
      await setHeaderLanguage(page, isGerman ? 'en' : 'de');
      await expect(checkFit).toPass({ timeout: 5_000 });
      await setHeaderLanguage(page, language);
      await chooseLens(page, isGerman ? 'Arbeitsplatzdichte' : 'Workplace employment density');
      if ((await legendToggle.getAttribute('aria-expanded')) === 'false')
        await legendToggle.click();
      await expect(page.locator('.legend .swatches li')).toHaveCount(6);
      await expect(checkFit).toPass({ timeout: 5_000 });

      const scale = page.getByRole('img', {
        name: isGerman ? /^Kartenmaßstab · / : /^Map scale · /,
      });
      const lengthMatchesZoom = async () => {
        const label = (await scale.textContent())!.trim();
        const number = isGerman
          ? label.replaceAll('.', '').replace(',', '.')
          : label.replaceAll(',', '');
        const metres = Number.parseFloat(number) * (label.endsWith('km') ? 1000 : 1);
        const rule = (await scale.locator('.scale-rule').boundingBox())!;
        const zoom = await page.evaluate(() => window.__atlas!.view!.zoom);
        return Math.abs(rule.width - (metres * zoom) / WIDTH);
      };
      await expect(scale).toBeVisible();
      await expect.poll(lengthMatchesZoom).toBeLessThan(0.05);
      // the bar aims at ~100 px (round 3 saw 45 px at 1600 and 107 px at 1280)
      const rule = (await scale.locator('.scale-rule').boundingBox())!.width;
      expect(rule).toBeGreaterThanOrEqual(70);
      expect(rule).toBeLessThanOrEqual(142);

      const expected =
        width === 390
          ? ['Wien', 'Graz', 'Innsbruck']
          : [
              'Wien',
              'Graz',
              'Linz',
              'Innsbruck',
              'Klagenfurt am Wörthersee',
              'St. Pölten',
              'Villach',
              'Wels',
              'Bregenz',
              'Eisenstadt',
            ];
      await expect
        .poll(() =>
          page.evaluate(() => ({
            drained: window.__atlas!.labelIdle,
            visible: window.__atlas!.visibleLabels,
          })),
        )
        .toEqual({ drained: true, visible: expect.arrayContaining(expected) });
      if (output)
        await page.screenshot({
          path: join(output, `at-workplace-${language}-${width}x${height}.png`),
        });
      const before = (await scale.locator('.scale-rule').boundingBox())!.width;
      await page.locator('.zoom-tools button').first().click();
      await expect
        .poll(async () => (await scale.locator('.scale-rule').boundingBox())!.width)
        .not.toBe(before);
      await expect.poll(lengthMatchesZoom).toBeLessThan(0.05);
    });
  }
}
