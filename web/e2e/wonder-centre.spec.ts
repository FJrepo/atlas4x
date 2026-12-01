import { existsSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import { center, WIDTH, type Point } from '../src/app/core/grid/grid';
import type { TileIndex } from '../src/app/core/release/release';
import type { WonderFeature } from '../src/app/core/release/wonder-features';
import type { MapView } from '../src/app/map/map-renderer';

const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const edition: string | undefined = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).at
  : undefined;
const features = new URL(`${edition}/tiles/wonder-features.json`, releases);
const evidence = process.env['ATLAS_WONDER_CENTRE_CAPTURE'];

test.skip(!existsSync(features), 'Requires the Austrian release with wonder features.');

async function openMap(page: Page, view: MapView, theme = 'dark', markers = true) {
  await page.addInitScript((value) => localStorage.setItem('atlas4x.theme', value), theme);
  await page.goto(
    `/?release=at&lang=en&lens=terrain&benchmark&view=${view.x},${view.y},${view.zoom}&wonders=${Number(markers)}`,
  );
  await page.waitForFunction(() => window.__atlas?.ready && window.__atlas.labelIdle);
}

async function mapPosition(page: Page, point: Point) {
  return page.evaluate(
    ({ point: [x, y], hexWidth }) => {
      const { view } = window.__atlas!;
      const canvas = document.querySelector('.map-canvas canvas')!.getBoundingClientRect();
      const free = document.querySelector('.map-space')!.getBoundingClientRect();
      const sheet = document.querySelector('#atlas-inspector');
      let { top, bottom } = free;
      if (sheet && innerWidth <= 640) {
        const legend = document.querySelector('.map-space .legend')!.getBoundingClientRect();
        const zoom = document.querySelector('.map-space .map-tools')!.getBoundingClientRect();
        top = Math.max(top, legend.bottom, zoom.bottom);
        bottom = sheet.getBoundingClientRect().top;
      }
      return {
        x: canvas.left + canvas.width / 2 + ((x - view!.x) * view!.zoom) / hexWidth,
        y: canvas.top + canvas.height / 2 - ((y - view!.y) * view!.zoom) / hexWidth,
        centreX: free.left + free.width / 2,
        centreY: (top + bottom) / 2,
        width: free.width,
        height: bottom - top,
        zoom: view!.zoom,
      };
    },
    { point, hexWidth: WIDTH },
  );
}

for (const scenario of [
  {
    name: 'desktop-riesenrad',
    wonder: 'Wiener Riesenrad',
    id: 'curated-wiener-riesenrad',
    viewport: { width: 1440, height: 900 },
    view: { x: 4770000, y: 2790000, zoom: 60 },
    theme: 'dark',
  },
  {
    name: 'desktop-border',
    wonder: 'Hoher Ifen',
    id: 'curated-hoher-ifen',
    viewport: { width: 1440, height: 900 },
    view: { x: 4375000, y: 2720000, zoom: 32 },
    theme: 'light',
  },
  {
    name: 'phone-riesenrad',
    wonder: 'Wiener Riesenrad',
    id: 'curated-wiener-riesenrad',
    viewport: { width: 390, height: 844 },
    view: { x: 4785000, y: 2810000, zoom: 42 },
    theme: 'dark',
  },
]) {
  test(`Wonders map pin centres ${scenario.wonder} · ${scenario.name}`, async ({ page }) => {
    await page.setViewportSize(scenario.viewport);
    await openMap(page, scenario.view, scenario.theme);
    const wonders: WonderFeature[] = JSON.parse(readFileSync(features, 'utf8'));
    const { tile, x, y } = wonders.find(({ id }) => id === scenario.id)!.sites[0];
    const { q, r }: Pick<TileIndex, 'q' | 'r'> = JSON.parse(
      readFileSync(new URL(`${edition}/tiles/index.json`, releases), 'utf8'),
    );
    const point: Point = [x, y];
    await page.getByRole('button', { name: 'Wonders', exact: true }).click();
    const panel = page.getByRole('dialog', { name: 'Wonders', exact: true });
    await panel.getByRole('searchbox').fill(scenario.wonder);
    await panel.getByRole('button', { name: `Show on map · ${scenario.wonder}` }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.locator('.inspector')).toBeVisible();
    await expect(page.locator('.map-canvas')).toBeFocused();
    await page.waitForFunction(
      (key) => window.__atlas?.selected === key && window.__atlas.labelIdle,
      `${q[tile]}_${r[tile]}`,
    );
    if (evidence === 'before' || evidence === 'after') {
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.screenshot({
        path: `../data/evidence/wonder-centre/${scenario.name}-${evidence}.png`,
        animations: 'disabled',
      });
    }

    await expect(async () => {
      const { x, y, centreX, centreY, width, height, zoom } = await mapPosition(page, point);
      expect(height, 'unobstructed map height').toBeGreaterThan(0);
      const horizontal = Math.abs(x - centreX) / width;
      const vertical = Math.abs(y - centreY) / height;
      expect(horizontal, 'horizontal distance as a share of free width').toBeLessThanOrEqual(0.1);
      expect(vertical, 'vertical distance as a share of free height').toBeLessThanOrEqual(0.1);
      if (scenario.name === 'desktop-border') expect(zoom).toBeGreaterThan(scenario.view.zoom);
      else expect(zoom).toBe(scenario.view.zoom);
      if (evidence === 'after') {
        console.log(
          `${scenario.name}: ${(horizontal * 100).toFixed(2)}% x, ${(vertical * 100).toFixed(2)}% y at zoom ${zoom}`,
        );
      }
    }).toPass({ timeout: 5000 });
  });
}

test('clicking an already visible hex keeps the camera still', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const [q, r] = [625, 644];
  const point = center(q, r);
  await openMap(page, { x: point[0] + 33000, y: point[1] - 5500, zoom: 50 }, 'dark', false);
  const before = await page.evaluate(() => window.__atlas!.view);
  const { x, y } = await mapPosition(page, point);
  await page.mouse.click(x, y);
  await page.waitForFunction((key) => window.__atlas?.selected === key, `${q}_${r}`);
  await expect(page.locator('.inspector')).toBeVisible();
  await page.waitForFunction(() => window.__atlas?.labelIdle);
  expect(await page.evaluate(() => window.__atlas!.view)).toEqual(before);
});
