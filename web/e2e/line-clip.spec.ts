import { expect, test } from '@playwright/test';
import type {} from '../src/app/app';
import { center, ROW_SPACING, WIDTH, type Point } from '../src/app/core/grid/grid';
import { preserveMapPixels } from './canvas-pixels';

test(
  'fades ground and fog linework over seven hexes and clips ink at the release edge',
  { tag: '@swiftshader' },
  async ({ page, request }) => {
    const path = '/releases/mock-0.1';
    const file = await request.get(`${path}/tiles/index.json`);
    expect(file.ok()).toBe(true);
    const { q, r }: { q: number[]; r: number[] } = await file.json();
    const centers = q.map((column, i) => center(column, r[i]));
    const east = Math.max(...centers.map(([x]) => x));
    const sampleR = (Math.min(...r) + Math.max(...r)) / 2 + 5;
    const [, northing] = centers
      .filter(([x]) => x === east)
      .reduce((a, b) =>
        Math.abs(a[1] - center(0, sampleR)[1]) < Math.abs(b[1] - center(0, sampleR)[1]) ? a : b,
      );
    const edge = east + WIDTH / 2;
    const crossing = northing + WIDTH * 0.14;
    const parallel = edge - WIDTH * 0.01;
    const covered = northing - 12 * ROW_SPACING;
    const coveredCrossing = covered + WIDTH * 0.14;

    // Fit by height so the whole decorative margin is visible to the east.
    await page.setViewportSize({ width: 1800, height: 600 });
    await preserveMapPixels(page);
    await page.route('**/mock-0.1/tiles/country-shares.json', async (route) => {
      const response = await route.fetch();
      const { tile, iso, share }: { tile: number[]; iso: string[]; share: number[] } =
        await response.json();
      const rows = tile.flatMap((id, i) => {
        const [x, y] = centers[id];
        return x > east - 8 * WIDTH && Math.abs(y - northing) <= 3 * ROW_SPACING ? [] : [i];
      });
      await route.fulfill({
        json: {
          tile: rows.map((i) => tile[i]),
          iso: rows.map((i) => iso[i]),
          share: rows.map((i) => share[i]),
        },
      });
    });
    // Empty other line layers so the sample isolates river pixels.
    let showRiver = true;
    await page.route('**/mock-0.1/lines/*.json', (route) => {
      const layer = new URL(route.request().url()).pathname.split('/').at(-1)!.slice(0, -5);
      const features =
        showRiver && layer === 'rivers'
          ? [
              {
                class: 1,
                coords: [
                  [edge - 8 * WIDTH, crossing],
                  [edge + WIDTH, crossing],
                ],
              },
              {
                class: 1,
                coords: [
                  [parallel, northing],
                  [parallel, northing - WIDTH * 0.18],
                ],
              },
              {
                class: 1,
                coords: [
                  [edge - 2 * WIDTH, coveredCrossing],
                  [edge + WIDTH, coveredCrossing],
                ],
              },
            ]
          : [];
      return route.fulfill({ json: { layer, features } });
    });
    const distances = [7.5, 6.5, 5.5, 4.5, 3.5, 2.5, 1.5, 0.5, 0.08];
    const fogPoints: Point[] = distances.map((d) => [edge - WIDTH * d, crossing]);
    const clippedPoints: Point[] = [
      [edge + WIDTH * 0.08, crossing], // Beyond the crossing's clipped end.
      [parallel - WIDTH * 0.01, northing - WIDTH * 0.09],
      [parallel + WIDTH * 0.08, northing - WIDTH * 0.09],
      [edge - WIDTH * 0.08, coveredCrossing], // Full-strength ink right up to a covered edge.
      [edge + WIDTH * 0.08, coveredCrossing],
    ];
    const marginPoints: Point[] = Array.from({ length: 10 }, (_, i) => [
      edge + WIDTH * (i + 0.5),
      crossing,
    ]);
    const points = [...fogPoints, ...clippedPoints, ...marginPoints];
    const sample = async () => {
      await page.goto('/?release=mock-0.1&lens=population');
      await expect
        .poll(() => page.evaluate(() => window.__atlas?.renderedFrames ?? 0))
        .toBeGreaterThan(0);
      await expect.poll(() => page.evaluate(() => window.__atlas?.lineIdle)).toBe(true);
      return page.locator('.map-canvas canvas').evaluate(
        (source: HTMLCanvasElement, { points, hexWidth }) => {
          const { width, height } = source;
          const copy = document.createElement('canvas');
          copy.width = width;
          copy.height = height;
          const ctx = copy.getContext('2d')!;
          ctx.drawImage(source, 0, 0);
          const view = window.__atlas!.view!;
          const scale = width / source.clientWidth;
          return points.map(([x, y]) => {
            const px = Math.floor(width / 2 + ((x - view.x) * view.zoom * scale) / hexWidth);
            const py = Math.floor(height / 2 - ((y - view.y) * view.zoom * scale) / hexWidth);
            if (px < 0 || px >= width || py < 0 || py >= height)
              throw new Error('Sample off canvas');
            return [...ctx.getImageData(px, py, 1, 1).data];
          });
        },
        { points, hexWidth: WIDTH },
      );
    };
    const withRiver = await sample();
    showRiver = false;
    const ground = await sample();
    const contrast = (a: number[], b: number[]) =>
      Math.max(...a.map((value, c) => Math.abs(value - b[c])));
    const ink = withRiver.map((pixel, i) => contrast(pixel, ground[i]));
    const fogInk = ink.slice(0, fogPoints.length);
    expect(fogInk[0], `Fog line contrast: ${fogInk.join(', ')}`).toBeGreaterThan(20);
    expect(fogInk[3]).toBeGreaterThan(fogInk[6] + 10);
    expect(fogInk.at(-1)).toBeLessThan(4);
    for (let i = 1; i < fogInk.length; i++)
      expect(fogInk[i]).toBeLessThanOrEqual(fogInk[i - 1] + 3);
    const [outside, parallelInside, parallelOutside, fullInside, fullOutside] = ink.slice(
      fogPoints.length,
    );
    expect(outside).toBe(0);
    expect(parallelInside).toBeLessThan(4);
    expect(parallelOutside).toBe(0);
    expect(fullInside).toBeGreaterThan(20);
    expect(fullOutside).toBe(0);

    const margin = ground
      .slice(-marginPoints.length)
      .map((pixel) => contrast(pixel, ground.at(-1)!));
    expect(margin[0]).toBeGreaterThan(3);
    expect(margin[1]).toBeGreaterThanOrEqual(margin[0] - 2);
    expect(margin[4], `Margin contrast: ${margin.join(', ')}`).toBeGreaterThan(0);
    expect(margin[6]).toBeLessThan(margin[3]);
    expect(margin.slice(8)).toEqual([0, 0]);
    for (let i = 1; i < margin.length; i++)
      expect(margin[i]).toBeLessThanOrEqual(margin[i - 1] + 2);
    expect(withRiver.every((pixel) => pixel[3] === 255)).toBe(true);
  },
);
