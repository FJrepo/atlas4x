import { fadeToLattice, fogWeights } from '../src/app/map/fog-edge';
import { hexColor, rgb } from '../src/app/map/palette';
import type { MapTheme } from '../src/app/map/map-theme';
import { expect, type Page } from '@playwright/test';
import { tileKey } from '../src/app/core/grid/grid';
import type { TileIndex } from '../src/app/core/release/release';
import { mapTheme, type ThemeId } from '../src/app/map/map-theme';

/** The seam colour the lattice uses in a theme (the renderer passes the theme's outside colour). */
function themeSeamColor(id: ThemeId): string {
  const theme = mapTheme(id);
  return theme.latticeSeam(theme.lattice(theme.outside));
}

// Keep the submitted frame readable even after the browser composites it.
export function preserveMapPixels(page: Page) {
  return page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type: string, options?: object) {
      return Reflect.apply(getContext, this, [
        type,
        type.startsWith('webgl') ? { ...options, preserveDrawingBuffer: true } : options,
      ]);
    } as typeof getContext;
  });
}

export async function expectHexBorder(page: Page) {
  const themeId: ThemeId =
    (await page.evaluate(() => document.documentElement.dataset['theme'])) === 'light'
      ? 'light'
      : 'dark';
  const seamColor = themeSeamColor(themeId);
  const result = await page
    .locator('.map-canvas canvas')
    .evaluate((source: HTMLCanvasElement, seamColor) => {
      const { width, height } = source;
      const copy = document.createElement('canvas');
      copy.width = width;
      copy.height = height;
      const context = copy.getContext('2d')!;
      const theme = getComputedStyle(source);
      const readColor = (color: string) => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        return new Uint32Array(context.getImageData(0, 0, 1, 1).data.buffer)[0];
      };
      const backgroundColors = ['--map-background', '--paper'].map((token) =>
        readColor(theme.getPropertyValue(token).trim()),
      );
      const seam = readColor(seamColor);
      const gl = source.getContext('webgl2') ?? source.getContext('webgl')!;
      const clear = Array.from(gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array, (channel) =>
        Math.round(channel * 255),
      );
      context.clearRect(0, 0, 1, 1);
      context.drawImage(source, 0, 0);
      const { data } = context.getImageData(0, 0, width, height);
      const pixels = new Uint32Array(data.buffer);
      const edges = [0, 0, 0, 0];
      let transparent = 0;
      let seams = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = y * width + x;
          const isTransparent = data[4 * i + 3] !== 255;
          if (isTransparent) transparent++;
          const bare = isTransparent || backgroundColors.includes(pixels[i]);
          const isSeam = pixels[i] === seam;
          if (!bare && !isSeam) continue;
          if (y === 0) edges[0]++;
          if (y === height - 1) edges[1]++;
          if (x === 0) edges[2]++;
          if (x === width - 1) edges[3]++;
          if (isSeam) seams++;
        }
      }
      return { edges, transparent, seams, clear, sampled: 2 * (width + height) };
    }, seamColor);
  expect(result.sampled).toBeGreaterThan(1000);
  expect(result.edges, 'bare canvas pixels on the top, bottom, left and right').toEqual([
    0, 0, 0, 0,
  ]);
  expect(result.clear, `the framebuffer uses the ${themeId} grid seam colour`).toEqual([
    ...rgb(seamColor),
    255,
  ]);
  expect(result.transparent, 'transparent canvas pixels').toBe(0);
  expect(result.seams, 'only isolated subpixel seams can show the clear colour').toBeLessThan(50);
}

/** Expected palette colour at a fogged tile after blending the edge of the release into its lattice. */
export function foggedFill(
  tiles: { q: readonly number[]; r: readonly number[]; role: TileIndex['role'] },
  index: number,
  color: string,
  theme: MapTheme,
  outside = false,
  fog = tiles.role.map((role) => role !== 'full'),
): string {
  const { q, r } = tiles;
  const byKey = new Map(q.map((column, i) => [tileKey(column, r[i]), i]));
  const [red, green, blue] = fadeToLattice(
    rgb(outside ? color : theme.fog(color)),
    theme.lattice(theme.outside),
    fogWeights({ q: Int32Array.from(q), r: Int32Array.from(r), byKey }, fog)[index],
  );
  return hexColor(red, green, blue);
}
