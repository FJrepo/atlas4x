import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import { center, RADIUS, vertices, WIDTH } from '../src/app/core/grid/grid';
import type { CountryShares, Manifest, TileIndex } from '../src/app/core/release/release';
import { fogTiles } from '../src/app/core/release/tile-coverage';
import { coverageBounds, fitHexes, mapFit } from '../src/app/map/map-fit';
import type { MapView } from '../src/app/map/map-renderer';
import type { ScreenArea } from '../src/app/map/place-labels';
import { expectHexBorder, preserveMapPixels } from './canvas-pixels';

const releases = new URL('../../data/releases/', import.meta.url);
const read = <T>(path: string, base = releases): T =>
  JSON.parse(readFileSync(new URL(path, base), 'utf8'));
const alias = existsSync(new URL('aliases.json', releases))
  ? read<Record<string, string>>('aliases.json')['at']
  : undefined;
const directory = new URL(`${alias}/`, releases);
const available = existsSync(new URL('tiles/index.json', directory));

const currentView = (page: Page) => page.evaluate(() => window.__atlas!.view!);

function checkAxis(start: number, end: number, workspaceStart: number, workspaceEnd: number) {
  if (end - start > workspaceEnd - workspaceStart) {
    expect(start).toBeLessThanOrEqual(workspaceStart + 0.5);
    expect(end).toBeGreaterThanOrEqual(workspaceEnd - 0.5);
  } else {
    const centre = (start + end) / 2;
    expect(centre).toBeGreaterThanOrEqual(workspaceStart - 0.5);
    expect(centre).toBeLessThanOrEqual(workspaceEnd + 0.5);
  }
}

for (const [width, height, zoom] of [
  [1600, 1000, 28],
  [390, 844, 14],
] as const) {
  // The night atlas is the default; the light map must show only hexagons at the edges as well.
  for (const theme of ['dark', 'light'] as const) {
    test(
      `Austria camera stops at each edge with the inspector open · ${width}×${height}${theme === 'light' ? ' · light' : ''}`,
      { tag: '@swiftshader' },
      async ({ page }) => {
        test.skip(!available, 'The published Austria release is optional');
        await page.setViewportSize({ width, height });
        await preserveMapPixels(page);
        await page.addInitScript((id) => localStorage.setItem('atlas4x.theme', id), theme);
        const screenDir = process.env['ATLAS_P2_SCREEN_DIR'];
        if (screenDir) mkdirSync(screenDir, { recursive: true });
        const evidence = async (name: string) => {
          await expect.poll(() => page.evaluate(() => window.__atlas?.lineIdle)).toBe(true);
          await expectHexBorder(page);
          if (screenDir) {
            await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
            await page.screenshot({
              path: join(
                screenDir,
                `${width}x${height}${theme === 'light' ? '-light' : ''}-${name}.png`,
              ),
            });
          }
        };
        const tiles = read<Pick<TileIndex, 'count' | 'role'> & { q: number[]; r: number[] }>(
          'tiles/index.json',
          directory,
        );
        const manifest = read<Manifest>('manifest.json', directory);
        const shares = read<CountryShares>('tiles/country-shares.json', directory);
        const fog = fogTiles(tiles, manifest.countries, shares);
        const grid = { q: Int32Array.from(tiles.q), r: Int32Array.from(tiles.r) };
        const coverage = coverageBounds(grid, fog)!;
        const [coverageLeft, coverageBottom, coverageRight, coverageTop] = coverage;
        const hexVertices = tiles.q.flatMap((q, index) => vertices(q, tiles.r[index]));
        const eastings = hexVertices.map(([x]) => x);
        const northings = hexVertices.map(([, y]) => y);
        const west = Math.min(...eastings);
        const east = Math.max(...eastings);
        const south = Math.min(...northings);
        const north = Math.max(...northings);

        const oldView = `99000000,-99000000,${zoom}`;
        await page.goto(`/?release=at&tile=631_639&view=${oldView}&benchmark`);
        await expect
          .poll(() => page.evaluate(() => window.__atlas))
          .toMatchObject({
            ready: true,
            releaseId: alias,
          });
        const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
        await expect(inspector.locator('.tile-id')).toHaveText('Map tile 631_639');
        await expect(page.locator('.coverage-totals')).toBeHidden();

        const areas = await page.evaluate(() =>
          [
            ...document.querySelectorAll(
              '.map-space, .map-space :is(.legend, .compass-rose, .map-tools)',
            ),
          ]
            .map((element) => element.getBoundingClientRect())
            .filter(({ width, height }) => width > 0 && height > 0)
            .map((box) => box.toJSON() as ScreenArea),
        );
        const [workspace, ...overlays] = areas;
        const { area: free, zoom: coverageZoom } = mapFit(
          workspace,
          overlays,
          (coverageRight - coverageLeft) / WIDTH,
          (coverageTop - coverageBottom) / WIDTH,
          fitHexes(grid, fog, coverage),
        );
        const pointOnScreen = ([x, y]: readonly [number, number], view: MapView) => ({
          x: width / 2 + ((x - view.x) * view.zoom) / WIDTH,
          y: height / 2 - ((y - view.y) * view.zoom) / WIDTH,
        });
        const project = (view: MapView) => ({
          left: pointOnScreen([west + WIDTH / 2, 0], view).x,
          right: pointOnScreen([east - WIDTH / 2, 0], view).x,
          top: pointOnScreen([0, north - RADIUS], view).y,
          bottom: pointOnScreen([0, south + RADIUS], view).y,
        });
        const checkBounds = async () => {
          const projected = project(await currentView(page));
          checkAxis(projected.left, projected.right, workspace.left, workspace.right);
          checkAxis(projected.top, projected.bottom, workspace.top, workspace.bottom);
          return projected;
        };
        await expect(async () => {
          const projected = await checkBounds();
          expect(Math.abs(projected.right - workspace.right)).toBeLessThan(0.5);
          // Header totals can resize the viewport after the URL camera is restored.
          expect((await currentView(page)).y).toBeLessThan((north + south) / 2);
        }).toPass({ timeout: 5_000 });
        expect(new URL(page.url()).searchParams.get('view')).not.toBe(oldView);

        const inset = 12;
        const midX = (free.left + free.right) / 2;
        const midY = (free.top + free.bottom) / 2;
        const drag = async (fromX: number, fromY: number, toX: number, toY: number) => {
          await page.mouse.move(fromX, fromY);
          await page.mouse.down();
          await page.mouse.move(toX, toY, { steps: 3 });
          await checkBounds();
          await page.mouse.up();
        };
        const left = free.left + inset;
        const right = free.right - inset;
        const bottom = free.bottom - inset;
        // Start phone gestures below the controls so they reach the canvas.
        const legend = (await page.locator('.legend').boundingBox())!;
        const tools = width === 390 ? await page.locator('.map-tools').boundingBox() : null;
        const gestureTop = tools
          ? Math.max(free.top, legend.y + legend.height, tools.y + tools.height)
          : free.top;
        const top = gestureTop + inset;
        const horizontalY = (top + bottom) / 2;
        const legendRight = legend.x + legend.width;
        const verticalX =
          tools || midX < legendRight ? (legendRight + (tools?.x ?? right)) / 2 : midX;
        for (const y of [top, bottom]) {
          expect(
            await page.evaluate(
              ([x, y]) => document.elementFromPoint(x, y)?.tagName,
              [verticalX, y],
            ),
          ).toBe('CANVAS');
        }
        for (const x of [left, right]) {
          expect(
            await page.evaluate(
              ([x, y]) => document.elementFromPoint(x, y)?.tagName,
              [x, horizontalY],
            ),
          ).toBe('CANVAS');
        }
        const horizontalSwipes = Math.ceil(((east - west) * zoom) / WIDTH / (right - left));
        const verticalSwipes = Math.ceil(((north - south) * zoom) / WIDTH / (bottom - top));
        for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
          // Start each drag from the same centre to capture the four sides independently.
          await page.evaluate((view) => window.__atlas!.setBenchmarkView!(view), {
            x: (west + east) / 2,
            y: (south + north) / 2,
            zoom,
          });
          const horizontal = edge === 'left' || edge === 'right';
          const swipes = horizontal ? horizontalSwipes : verticalSwipes;
          for (let i = 0; i < swipes; i++) {
            if (edge === 'left') await drag(left, horizontalY, right, horizontalY);
            if (edge === 'right') await drag(right, horizontalY, left, horizontalY);
            if (edge === 'top') await drag(verticalX, top, verticalX, bottom);
            if (edge === 'bottom') await drag(verticalX, bottom, verticalX, top);
          }
          const projected = await checkBounds();
          expect(Math.abs(projected[edge] - workspace[edge])).toBeLessThan(0.5);
          await evidence(`zoom-in-${edge}`);
        }

        await page.mouse.move(right, top);
        await page.mouse.wheel(0, 3000);
        const releaseZoom = mapFit(free, [], (east - west) / WIDTH, (north - south) / WIDTH).zoom;
        const minZoom = Math.min(coverageZoom, releaseZoom);
        await expect.poll(async () => (await currentView(page)).zoom).toBeCloseTo(minZoom, 5);
        const checkContainedOverview = async () => {
          const view = await currentView(page);
          expect(pointOnScreen([west, 0], view).x).toBeGreaterThanOrEqual(free.left - 0.5);
          expect(pointOnScreen([east, 0], view).x).toBeLessThanOrEqual(free.right + 0.5);
          expect(pointOnScreen([0, north], view).y).toBeGreaterThanOrEqual(free.top - 0.5);
          expect(pointOnScreen([0, south], view).y).toBeLessThanOrEqual(free.bottom + 0.5);
        };
        await checkContainedOverview();
        await drag(left, top, right, bottom);
        await page.mouse.wheel(0, 3000);
        await checkContainedOverview();
        await evidence('zoom-out-all-edges');

        const overviewView = await currentView(page);
        const occupied = new Set(tiles.q.map((q, i) => `${q}_${tiles.r[i]}`));
        const latticeCenters = [];
        for (let tile = 0; tile < tiles.q.length; tile++) {
          const [q, r] = [tiles.q[tile], tiles.r[tile]];
          if (!occupied.has(`${q + 1}_${r}`)) latticeCenters.push(center(q + 1, r));
          if (!occupied.has(`${q - 1}_${r}`)) latticeCenters.push(center(q - 1, r));
        }
        const exposed = (points: ReturnType<typeof pointOnScreen>[]) =>
          page.evaluate(
            (points) =>
              points.find(({ x, y }) => document.elementFromPoint(x, y)?.tagName === 'CANVAS'),
            points,
          );
        const realTile = await exposed(
          tiles.q.map((q, i) => pointOnScreen(center(q, tiles.r[i]), overviewView)),
        );
        const latticeTile = await exposed(
          latticeCenters.map((point) => pointOnScreen(point, overviewView)),
        );
        expect(realTile).toBeDefined();
        expect(latticeTile).toBeDefined();
        const tooltip = page.locator('.map-tooltip');
        await page.mouse.move(realTile!.x, realTile!.y);
        await expect(tooltip).toBeVisible();
        await page.mouse.move(latticeTile!.x, latticeTile!.y);
        await expect(tooltip).toBeHidden();
        const selected = await page.evaluate(() => window.__atlas!.selected);
        await page.mouse.click(latticeTile!.x, latticeTile!.y);
        expect(await page.evaluate(() => window.__atlas!.selected)).toBe(selected);

        if (width === 390) {
          const session = await page.context().newCDPSession(page);
          const touches = (radius: number) =>
            [-radius, radius].map((dx, id) => ({ x: midX + dx, y: horizontalY, id }));
          await session.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: touches(24),
          });
          for (const radius of [32, 48, 70, 112]) {
            await session.send('Input.dispatchTouchEvent', {
              type: 'touchMove',
              touchPoints: touches(radius),
            });
          }
          await expect.poll(async () => (await currentView(page)).zoom).toBeGreaterThan(minZoom);
          await checkBounds();
          for (const radius of [84, 40, 12, 2]) {
            await session.send('Input.dispatchTouchEvent', {
              type: 'touchMove',
              touchPoints: touches(radius),
            });
          }
          await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await expect.poll(async () => (await currentView(page)).zoom).toBeCloseTo(minZoom, 5);
          await checkBounds();
          await session.detach();
        }

        await page.getByRole('button', { name: 'Show the whole map' }).click();
        await expect(async () => {
          const projected = pointOnScreen(
            [(coverageLeft + coverageRight) / 2, (coverageBottom + coverageTop) / 2],
            await currentView(page),
          );
          expect(Math.abs(projected.x - midX)).toBeLessThan(1);
          expect(Math.abs(projected.y - midY)).toBeLessThan(1);
        }).toPass({ timeout: 5_000 });
      },
    );
  }
}

for (const [width, height] of [
  [1600, 1000],
  [1440, 900],
] as const) {
  for (const selected of [null, '631_639']) {
    for (const target of ['900, 520', '617_637'] as const) {
      test(`wheel zoom anchors ${target} with the legend open · ${width}×${height} · ${selected ? 'inspector open' : 'no selection'}`, async ({
        page,
      }, testInfo) => {
        test.skip(!available, 'The published Austria release is optional');
        await page.setViewportSize({ width, height });
        await page.goto(`/?release=at&benchmark${selected ? `&tile=${selected}` : ''}`);
        await expect
          .poll(() => page.evaluate(() => window.__atlas))
          .toMatchObject({
            ready: true,
            releaseId: alias,
            selected,
            labelIdle: true,
          });
        const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
        if (selected) await expect(inspector).toBeVisible();
        else await expect(inspector).toBeHidden();
        const legend = page.getByRole('region', { name: 'Map legend' });
        await expect(legend).toBeVisible();

        const [x, y] = center(617, 637);
        const fitted = await currentView(page);
        const [cursorX, cursorY] =
          target === '900, 520'
            ? [900, 520]
            : [
                Math.round(width / 2 + ((x - fitted.x) * fitted.zoom) / WIDTH),
                Math.round(height / 2 - ((y - fitted.y) * fitted.zoom) / WIDTH),
              ];
        expect(
          await page.evaluate(
            ([x, y]) => document.elementFromPoint(x, y)?.tagName,
            [cursorX, cursorY],
          ),
        ).toBe('CANVAS');
        const worldUnderCursor = (view: MapView) => [
          view.x + ((cursorX - width / 2) * WIDTH) / view.zoom,
          view.y - ((cursorY - height / 2) * WIDTH) / view.zoom,
        ];
        const before = worldUnderCursor(fitted);
        const tooltip = page.locator('.map-tooltip');
        await page.mouse.move(cursorX, cursorY);
        const checkTooltip = async () => {
          await expect(tooltip).toBeVisible();
          await expect(tooltip).toContainText('617_637');
          await expect(tooltip).toContainText('Hollenstein an der Ybbs');
        };
        if (target === '617_637') await checkTooltip();

        const drift = [];
        let zoom = fitted.zoom;
        for (let step = 0; step < 8; step++) {
          await page.mouse.wheel(0, -140);
          await expect.poll(async () => (await currentView(page)).zoom).toBeGreaterThan(zoom);
          await expect.poll(() => page.evaluate(() => window.__atlas!.labelIdle)).toBe(true);
          if (target === '617_637') await checkTooltip();
          const view = await currentView(page);
          zoom = view.zoom;
          const after = worldUnderCursor(view);
          drift.push(Math.hypot(after[0] - before[0], after[1] - before[1]));
        }
        await testInfo.attach('wheel drift in metres', {
          body: JSON.stringify({ cursor: [cursorX, cursorY], drift }),
          contentType: 'application/json',
        });
        expect(Math.max(...drift)).toBeLessThan(WIDTH / 2);
        await expect(legend).toBeVisible();
        expect(await page.evaluate(() => window.__atlas!.selected)).toBe(selected);
      });
    }
  }
}
