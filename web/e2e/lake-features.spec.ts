import { preserveMapPixels } from './canvas-pixels';
import { openLayers } from './legend';
import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type {} from '../src/app/app';

const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const release = existsSync(aliases) ? JSON.parse(readFileSync(aliases, 'utf8')).at : undefined;
const available =
  release &&
  ['features/lakes.json', 'tiles/lake-features.json'].some((path) =>
    existsSync(new URL(`${release}/${path}`, releases)),
  );
const shaped = existsSync(new URL(`${release}/features/lake-shapes.json`, releases));
const legacy = shaped ? release.replace(/\.r\d+$/, '') : release;

test('still shows the area of Wörthersee on its tile with lake shapes', async ({ page }) => {
  test.skip(!available, 'The installed Austria release is optional');
  await page.goto('/?release=at&tile=626_605');
  const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
  await expect(inspector.getByText(/^Wörthersee · \d+(\.\d+)? km²$/)).toBeVisible();
  if (shaped) {
    await expect(
      (await openLayers(page)).getByRole('checkbox', { name: 'Lake markers' }),
    ).toHaveCount(0);
  }
});

test('older editions can still toggle their lake markers', async ({ page }) => {
  test.skip(
    !available || !existsSync(new URL(`${legacy}/manifest.json`, releases)),
    'Requires an installed Austria release with legacy lake features',
  );
  await page.goto(`/?release=${encodeURIComponent(legacy)}&tile=626_605`);
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
  const markers = (await openLayers(page)).getByRole('checkbox', { name: 'Lake markers' });
  await expect(markers).not.toBeChecked();
  const before = await page.evaluate(() => window.__atlas!.renderedFrames);
  await markers.check();
  await expect(markers).toBeChecked();
  await expect
    .poll(() => page.evaluate(() => window.__atlas!.renderedFrames))
    .toBeGreaterThan(before);
  await markers.uncheck();
  await expect(markers).not.toBeChecked();
});

for (const [theme, bank] of [
  ['dark', '#a4a679'],
  ['light', '#b4b789'],
] as const) {
  test(`Neusiedler See has a reed bank around the polygon in the ${theme} atlas`, async ({
    page,
  }) => {
    test.skip(!shaped, 'Requires the Austria edition with lake shapes');
    const read = (file: string) =>
      JSON.parse(readFileSync(new URL(`${release}/${file}`, releases), 'utf8'));
    const shapes = read('features/lake-shapes.json') as { name: string; waterTiles: number[] }[];
    const tiles = read('tiles/index.json') as { q: number[]; r: number[]; role: string[] };
    const lake = shapes.find((l) => l.name.startsWith('Neusiedler See'))!;
    const tile = lake.waterTiles.find((i) => tiles.role[i] === 'full')!;
    await page.addInitScript((t) => localStorage.setItem('atlas4x.theme', t), theme);
    await page.goto(`/?release=at&lens=terrain&tile=${tiles.q[tile]}_${tiles.r[tile]}`);
    await expect.poll(() => page.evaluate((i) => window.__atlas?.debugFill(i), tile)).toBe(bank);
    expect(read('tiles/terrain.class.json').values[tile]).toBe('water');
  });
}

test('open water grades from the moonlit north to the deep southern reach', async ({ page }) => {
  test.skip(!shaped, 'Requires the Austria edition with lake shapes');
  await preserveMapPixels(page);
  await page.addInitScript(() => localStorage.setItem('atlas4x.theme', 'dark'));
  await page.goto('/?release=at&lens=terrain&view=4825362,2766541,100');
  await expect
    .poll(() => page.evaluate(() => window.__atlas?.lineIdle && window.__atlas?.labelIdle))
    .toBe(true);
  // Both patches are inside the real shoreline, clear of the park lettering and of islands.
  const greens = await page.locator('.map-canvas canvas').evaluate((source: HTMLCanvasElement) => {
    const { viewport, view } = window.__atlas!;
    const copy = document.createElement('canvas');
    copy.width = source.width;
    copy.height = source.height;
    const ctx = copy.getContext('2d')!;
    ctx.drawImage(source, 0, 0);
    return [
      [4828499, 2775716],
      [4824317, 2760422],
    ].map(([x, y]) => {
      const sx = (0.5 + ((x - view!.x) * view!.zoom) / 5000 / viewport.width) * copy.width;
      const sy = (0.5 - ((y - view!.y) * view!.zoom) / 5000 / viewport.height) * copy.height;
      const data = ctx.getImageData(sx - 10, sy - 4, 21, 9).data;
      const greens = [];
      for (let i = 1; i < data.length; i += 4) greens.push(data[i]);
      greens.sort((a, b) => a - b);
      return greens[Math.floor(greens.length / 2)];
    });
  });
  expect(greens[0] - greens[1]).toBeGreaterThan(12);
});
