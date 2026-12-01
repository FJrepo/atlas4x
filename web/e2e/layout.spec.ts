import { openPhoneSearch, setHeaderLanguage } from './masthead';
import { legendDisclosure } from './legend';
import { existsSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { center, RADIUS, tileKey, WIDTH, type Point } from '../src/app/core/grid/grid';
import type {
  AdminUnit,
  CountryShares,
  Manifest,
  TileIndex,
} from '../src/app/core/release/release';
import { fogTiles } from '../src/app/core/release/tile-coverage';
import { coverageBounds, fitHexes, mapFit } from '../src/app/map/map-fit';
import type { MapView } from '../src/app/map/map-renderer';
import type {} from '../src/app/app';

const fixture = new URL('../../data/releases/mock-0.1-public/', import.meta.url);
const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, fixture), 'utf8'));
const cameraView = (page: Page) => page.evaluate(() => window.__atlas?.view);

function project(
  [x, y]: Point,
  { x: cx, y: cy, zoom }: MapView,
  viewport: { width: number; height: number },
) {
  return {
    x: viewport.width / 2 + ((x - cx) * zoom) / WIDTH,
    y: viewport.height / 2 - ((y - cy) * zoom) / WIDTH,
  };
}

async function expectViewport(
  page: Page,
  width: number,
  height: number,
  deviceScaleFactor: number,
) {
  const resolution = Math.min(
    deviceScaleFactor,
    2,
    Math.max(1, Math.sqrt(5_000_000 / (width * height))),
  );
  await expect
    .poll(() => page.locator('canvas').boundingBox())
    .toEqual({ x: 0, y: 0, width, height });
  await expect
    .poll(() => page.evaluate(() => window.__atlas))
    .toMatchObject({
      viewport: { width, height },
    });
  await expect
    .poll(async () => {
      const canvas = await page.evaluate(() => window.__atlas!.canvas);
      return Math.max(
        Math.abs(canvas.width - width * resolution),
        Math.abs(canvas.height - height * resolution),
      );
    })
    .toBeLessThan(1);
  expect(
    await page.evaluate(() => {
      window.scrollTo(1000, 1000);
      return {
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
        x: window.scrollX,
        y: window.scrollY,
      };
    }),
  ).toEqual({ width, height, x: 0, y: 0 });
}

async function expectFit(page: Page) {
  const viewport = page.viewportSize()!;
  const tiles = read<TileIndex>('tiles/index.json');
  const manifest = read<Manifest>('manifest.json');
  const fog = fogTiles(tiles, manifest.countries, read<CountryShares>('tiles/country-shares.json'));
  const bounds = coverageBounds(tiles, fog)!;
  const [minX, minY, maxX, maxY] = bounds;
  let zoom = 0;
  await expect(async () => {
    // Read the live camera and layout together, with fit overlays in their DOM order.
    const {
      view,
      boxes: [space, ...overlays],
    } = await page.evaluate(() => ({
      view: window.__atlas?.view,
      boxes: [
        ...document.querySelectorAll(
          '.map-space, .map-space :is(.map-tools, .legend, .compass-rose)',
        ),
      ]
        .map((element) => element.getBoundingClientRect())
        .filter(({ width, height }) => width > 0 && height > 0)
        .map(({ left, top, right, bottom }) => ({ left, top, right, bottom })),
    }));
    expect(view).toBeDefined();
    const { area: free, zoom: fittedZoom } = mapFit(
      space,
      overlays,
      (maxX - minX) / WIDTH,
      (maxY - minY) / WIDTH,
      fitHexes(tiles, fog, bounds),
    );
    expect(view!.zoom).toBeCloseTo(fittedZoom, 6);
    const topLeft = project([minX, maxY], view!, viewport);
    const bottomRight = project([maxX, minY], view!, viewport);
    expect(topLeft.x).toBeGreaterThanOrEqual(free.left - 0.01);
    expect(topLeft.y).toBeGreaterThanOrEqual(free.top - 0.01);
    expect(bottomRight.x).toBeLessThanOrEqual(free.right + 0.01);
    expect(bottomRight.y).toBeLessThanOrEqual(free.bottom + 0.01);
    zoom = view!.zoom;
  }).toPass({ timeout: 5_000 });
  return zoom;
}

for (const viewport of [
  { width: 1440, height: 900, dpr: 1 },
  { width: 2560, height: 1440, dpr: 2 },
  { width: 390, height: 844, dpr: 3 },
]) {
  const { width, height, dpr } = viewport;
  const mobile = width <= 640;
  test.describe(`${width}×${height}`, () => {
    test.use({ viewport: { width, height }, deviceScaleFactor: dpr });

    test('fills, fits and keeps selected tiles clear of the controls', async ({
      page,
    }, testInfo) => {
      const { count, q, r } = read<{ count: number; q: number[]; r: number[] }>('tiles/index.json');
      const units = read<AdminUnit[]>('admin/units.json');
      const unit = units.find(({ name }) => name === 'Falkenried')!;
      // A neighbouring hex still belongs to Falkenried and opens the tile inspector.
      const tile = q.findIndex((value, i) => value === q[unit.tile!] - 1 && r[i] === r[unit.tile!]);
      const key = tileKey(q[tile], r[tile]);
      const world = center(q[tile], r[tile]);

      await page.goto('/?release=mock-0.1-public');
      await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
      await expectViewport(page, width, height, dpr);
      await expect(page.locator('.release-tiles')).toBeHidden();
      await page.getByRole('button', { name: 'Data & edition' }).click();
      const totals = page.locator('.release-totals:visible');
      await expect(totals.locator('.release-tiles')).toHaveText(`Map tiles ${count}`);
      await expect(totals.locator('.coverage-label')).toHaveText('Full coverage:');
      await expect(totals.getByRole('definition').filter({ hasText: 'people' })).toHaveText(
        '247,238 people (partial)',
      );
      await expect(totals.getByRole('term').filter({ hasText: 'GDP' })).toBeVisible();
      await expect(totals).toContainText('€9.2 bn (partial)');
      await page.keyboard.press('Escape');
      await expect(page.locator('#vintage-details:popover-open')).toHaveCount(0);
      const fitZoom = await expectFit(page);
      const legend = page.getByRole('region', { name: 'Map legend' });
      await expect(legend).toBeInViewport();
      await expect(
        page.getByRole('link', { name: '© OpenStreetMap contributors' }),
      ).toBeInViewport();
      await expect(page.getByRole('link', { name: 'About & sources' })).toBeInViewport();
      await page.screenshot({
        path: testInfo.outputPath(`full-window-${width}x${height}.png`),
        scale: 'css',
      });

      const legendButton = legendDisclosure(page);
      await expect(legendButton).toHaveAttribute('aria-expanded', String(!mobile));
      await legendButton.click();
      await expect(legendButton).toHaveAttribute('aria-expanded', String(mobile));
      if (mobile) await legendButton.click();

      // Put the tile near an edge that the drawer will cover, using an explicit camera link.
      // At fit the camera can lock an axis, so zoom in to make this offset reachable.
      // On phones, keep the full hex small enough to fit in the map strip.
      const zoom = mobile ? 60 : fitZoom * 5;
      const point = mobile
        ? { x: width / 2, y: Math.round(height * 0.6) }
        : { x: width - 378, y: 240 };
      const view = [
        world[0] + ((width / 2 - point.x) * WIDTH) / zoom,
        world[1] - ((height / 2 - point.y) * WIDTH) / zoom,
        zoom,
      ];
      const link = [view[0].toFixed(1), view[1].toFixed(1), view[2].toFixed(6)].join(',');
      await page.goto(`/?release=mock-0.1-public&view=${link}`);
      await expect
        .poll(async () => {
          const camera = await cameraView(page);
          return (
            camera && [camera.x.toFixed(1), camera.y.toFixed(1), camera.zoom.toFixed(6)].join(',')
          );
        })
        .toBe(link);
      const tooltip = page.locator('.map-tooltip');
      await page.locator('.map-canvas').dispatchEvent('pointermove', {
        pointerType: 'touch',
        clientX: point.x,
        clientY: point.y,
      });
      await expect(tooltip).toBeHidden();
      await page.mouse.move(point.x, point.y);
      await expect(tooltip).toContainText(key);
      await expect(tooltip).toContainText('Falkenried');
      await expect(tooltip).toContainText('Terrain');
      await page.mouse.click(point.x, point.y);

      const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
      await expect(inspector.locator('.tile-id')).toContainText(key);
      const drawer = (await inspector.boundingBox())!;
      expect(mobile ? point.y : point.x).toBeGreaterThan(mobile ? drawer.y : drawer.x);
      const { area, overlays } = await page.evaluate(() => {
        const workspace = document.querySelector('.workspace')!.getBoundingClientRect();
        const map = document.querySelector('.map-space')!.getBoundingClientRect();
        return {
          area: {
            left: map.left,
            right: Math.max(workspace.right, map.right),
            top: workspace.top,
            bottom: workspace.bottom,
          },
          overlays: [...document.querySelectorAll('.inspector, .legend, .compass-rose, .map-tools')]
            .map((element) => element.getBoundingClientRect().toJSON())
            .filter(({ width, height }) => width > 0 && height > 0),
        };
      });
      const marginX = zoom / 2 + 5;
      const marginY = (zoom * RADIUS) / WIDTH + 5;
      const xs = [point.x, area.left + marginX, area.right - marginX];
      const ys = [point.y, area.top + marginY, area.bottom - marginY];
      for (const box of overlays) {
        xs.push(box.left - marginX, box.right + marginX);
        ys.push(box.top - marginY, box.bottom + marginY);
      }
      const clear = ({ x, y }: typeof point, tolerance = 0.001) =>
        x - marginX >= area.left - tolerance &&
        x + marginX <= area.right + tolerance &&
        y - marginY >= area.top - tolerance &&
        y + marginY <= area.bottom + tolerance &&
        overlays.every(
          (box) =>
            x + marginX <= box.left + tolerance ||
            x - marginX >= box.right - tolerance ||
            y + marginY <= box.top + tolerance ||
            y - marginY >= box.bottom - tolerance,
        );
      // The closest clear point is the old position or lies on the margin of an edge.
      const distance = ({ x, y }: typeof point) => Math.hypot(x - point.x, y - point.y);
      const minimum = Math.min(
        ...xs
          .flatMap((x) => ys.map((y) => ({ x, y })))
          .filter((target) => clear(target))
          .map(distance),
      );
      expect(minimum).toBeGreaterThan(0);
      await expect
        .poll(async () => {
          const current = project(world, (await cameraView(page))!, viewport);
          return clear(current, 1) ? Math.abs(distance(current) - minimum) : Infinity;
        })
        .toBeLessThan(1);
      expect((await cameraView(page))!.zoom).toBeCloseTo(zoom, 5);
      if (!mobile) {
        const dock = (await page.locator('.bottom-bar').boundingBox())!;
        // The inspector is only as tall as its content and floats above the dock with the masthead gap.
        expect(drawer.y + drawer.height).toBeLessThanOrEqual(dock.y - 7);
      }
      await page.getByRole('button', { name: 'Show the whole map' }).click();
      await expectFit(page);
      await page.keyboard.press('Escape');
      await expect(inspector).toBeHidden();

      const search = page.getByRole('combobox', { name: 'Search places' });
      await openPhoneSearch(page);
      await search.fill('Fálkenried');
      await expect(page.getByRole('option', { name: /Falkenried/ })).toBeVisible();
      await search.press('ArrowDown');
      await expect(search).toHaveAttribute('aria-activedescendant', 'place-match-0');
      await search.press('Enter');
      const municipality = read<{ id: string[]; labelTile: number[] }>(
        'explorer/municipality/units.json',
      );
      const labelTile = municipality.labelTile[municipality.id.indexOf(unit.id)];
      const labelPoint = center(q[labelTile], r[labelTile]);
      const city = page.getByRole('complementary', { name: 'Municipality profile' });
      await expect
        .poll(() => page.evaluate(() => window.__atlas?.selected))
        .toBe(tileKey(q[labelTile], r[labelTile]));
      await expect(city.getByRole('heading', { name: 'Falkenried' })).toBeVisible();
      const searchedDrawer = (await city.boundingBox())!;
      await expect
        .poll(async () => {
          const current = project(labelPoint, (await cameraView(page))!, viewport);
          return mobile ? current.y < searchedDrawer.y : current.x < searchedDrawer.x;
        })
        .toBe(true);
      await city.getByRole('button', { name: 'Close municipality profile' }).click();
      await expect(city).toBeHidden();

      const resized = mobile ? { width: 844, height: 390 } : { width: 390, height: 844 };
      await page.setViewportSize(resized);
      await expectViewport(page, resized.width, resized.height, dpr);
    });
  });
}

test('the desktop dock stays in place during zoom, pan and inspector changes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?release=mock-0.1-public');
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
  const dock = page.locator('.bottom-bar');
  const geometry = () =>
    dock.evaluate((bar) => {
      const selectors = [
        '.dock-legend',
        '.lens-bar',
        '.layers-trigger',
        '.scale-slot',
        '.map-credit',
        '.dock-help',
        '.zoom-tools',
      ];
      return [bar, ...selectors.map((selector) => bar.querySelector(selector)!)].map((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return { x, y, width, height };
      });
    });
  const initial = await geometry();
  const [bar, ...controls] = initial;
  expect(bar).toMatchObject({ x: 0, width: 1440, height: 48 });
  expect(bar.y + bar.height).toBe(900);
  for (const [index, control] of controls.entries()) {
    expect(control.y).toBeGreaterThanOrEqual(bar.y);
    expect(control.y + control.height).toBeLessThanOrEqual(900);
    if (index)
      expect(control.x).toBeGreaterThanOrEqual(controls[index - 1].x + controls[index - 1].width);
  }
  const legend = page.getByRole('region', { name: 'Map legend' });
  const panel = (await legend.boundingBox())!;
  // Legend and side panel float above the dock with the same gap as below the masthead.
  expect(bar.y - (panel.y + panel.height)).toBeCloseTo(8.32, 0);
  expect(panel.height).toBe(79);

  const map = page.getByRole('region', { name: 'Map', exact: true });
  await map.press('ArrowRight');
  const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
  await expect(inspector).toBeVisible();
  const drawer = (await inspector.boundingBox())!;
  expect(drawer.y + drawer.height).toBeLessThanOrEqual(bar.y - 7);
  expect(await geometry()).toEqual(initial);
  await inspector.getByRole('button', { name: 'Close tile inspector' }).click();
  await expect(inspector).toBeHidden();
  expect(await geometry()).toEqual(initial);

  const zoomIn = page.getByRole('button', { name: 'Zoom in', exact: true });
  const fittedZoom = (await cameraView(page))!.zoom;
  for (let i = 0; i < 4; i++) await zoomIn.click();
  await expect.poll(async () => (await cameraView(page))?.zoom).toBeGreaterThan(fittedZoom * 2);
  const view = await cameraView(page);
  await page.mouse.move(800, 420);
  await page.mouse.down();
  await page.mouse.move(710, 360, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => cameraView(page)).not.toEqual(view);
  expect(await geometry()).toEqual(initial);

  const toggle = legendDisclosure(page);
  await toggle.click();
  await expect(legend).toBeHidden();
  expect(await geometry()).toEqual(initial);
  await toggle.click();
  await expect(legend).toBeVisible();

  await page.setViewportSize({ width: 1215, height: 900 });
  await expect(page.locator('.dock-legend')).toHaveCount(0);
  let lens = (await page.locator('.lens-bar').boundingBox())!;
  let scale = (await page.locator('.scale-slot').boundingBox())!;
  expect(lens.y + lens.height).toBeLessThanOrEqual(scale.y);
  await page.setViewportSize({ width: 1216, height: 900 });
  await expect(page.locator('.dock-legend')).toBeVisible();
  lens = (await page.locator('.lens-bar').boundingBox())!;
  scale = (await page.locator('.scale-slot').boundingBox())!;
  expect(lens.y).toBeLessThan(scale.y + scale.height);
  expect(lens.y + lens.height).toBeGreaterThan(scale.y);

  await page.setViewportSize({ width: 641, height: 900 });
  await expect(page.locator('.dock-legend')).toHaveCount(0);
  for (const language of ['en', 'de'] as const) {
    if (language === 'de') await setHeaderLanguage(page, language);
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    for (const selector of ['.map-scale', '.map-credit a', '.dock-help', '.zoom-tools button']) {
      for (const target of await dock.locator(selector).all()) {
        await expect(target).toBeInViewport({ ratio: 1 });
      }
    }
  }
});

for (const release of ['fixture', 'mock-0.1-public']) {
  test(`German edition title keeps the search and toolbar usable · ${release}`, async ({
    page,
  }) => {
    if (release === 'fixture') {
      const aliases = new URL('../aliases.json', fixture);
      const edition = existsSync(aliases)
        ? JSON.parse(readFileSync(aliases, 'utf8')).fixture
        : undefined;
      test.skip(
        !edition || !existsSync(new URL(`../${edition}/manifest.json`, fixture)),
        'Requires the published fixture',
      );
    }
    await page.goto(`/?release=${release}&lang=de&dev=1`);
    const search = page.getByRole('combobox', { name: 'Orte suchen' });
    const masthead = page.locator('.masthead');
    await expect(search).toBeEnabled();
    for (const width of [1280, 1366, 1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await openPhoneSearch(page);
      await expect
        .poll(async () => (await search.boundingBox())?.width)
        .toBeGreaterThanOrEqual(128);
      const overlaps = await masthead.evaluate((header) => {
        const elements = [
          ...header.querySelectorAll(
            ':scope > .primary-tools button, :scope > .header-search input, :scope > .utilities-trigger, :scope > .header-actions button, :scope > .release-details-button',
          ),
        ].filter((element) => element.checkVisibility({ visibilityProperty: true }));
        return elements.flatMap((element, i) => {
          const a = element.getBoundingClientRect();
          return elements.slice(i + 1).flatMap((other) => {
            const b = other.getBoundingClientRect();
            const overlap =
              Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
              Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
            const label = (control: Element) =>
              control.getAttribute('aria-label') || control.textContent?.trim();
            return overlap ? [[label(element), label(other)]] : [];
          });
        });
      });
      expect(overlaps, `${width}px`).toEqual([]);
    }
  });
}
