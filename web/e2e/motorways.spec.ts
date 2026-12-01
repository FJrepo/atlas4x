import { existsSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import { labelBox } from '../src/app/map/place-labels';
import { ROUTE_SHIELD_HEIGHT, routeShieldWidth } from '../src/app/map/route-shield-layout';
import { openLayers, openLegendSigns } from './legend';

const release = 'at-2026.16+rules-0.4.0.r2-public';
const url = `/?release=${encodeURIComponent(release)}&benchmark&lang=de&lens=terrain`;

async function settled(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(
          () => window.__atlas?.ready && window.__atlas.lineIdle && window.__atlas.labelIdle,
        ),
      { timeout: 15_000 },
    )
    .toBe(true);
}

test('highways and primary roads have independent visibility, with spaced shields and a persistent layer toggle', async ({
  page,
}) => {
  test.skip(
    !existsSync(new URL(`../../data/releases/${release}/manifest.json`, import.meta.url)),
    'Requires the public Austria .16 edition',
  );
  await page.goto(url);
  await settled(page);
  const sheet = await openLegendSigns(page);
  const highway = sheet.getByText('Autobahn / Schnellstraße', { exact: true });
  const primary = sheet.getByText('Hauptstraße', { exact: true });
  const rail = sheet.getByText('Bahn', { exact: true });
  await expect(highway).toBeVisible();
  await expect(primary).toHaveCount(0);
  expect(await page.evaluate(() => window.__atlas!.visibleRouteShields)).toEqual([]);
  expect(await page.evaluate(() => window.__atlas!.lineChunks?.level)).toBe('overview');

  await page.evaluate(() =>
    window.__atlas!.setBenchmarkView!({ x: 4714000, y: 2713500, zoom: 46 }),
  );
  await settled(page);
  await expect(primary).toBeVisible();
  await expect(rail).toBeVisible();
  const { shields, places } = await page.evaluate(() => ({
    shields: window.__atlas!.visibleRouteShields,
    places: window.__atlas!.visiblePlaceTargets,
  }));
  expect(places.length).toBeGreaterThan(0);
  expect(shields.some(({ route }) => route === 'S6')).toBe(true);
  const boxes = places.flatMap(({ text, dot, chips }) => [
    text,
    labelBox(dot.x, dot.y, dot.radius * 2, dot.radius * 2, 0),
    ...(chips ?? []),
  ]);
  for (const [i, { route, x, y }] of shields.entries()) {
    const box = labelBox(x, y, routeShieldWidth(route), ROUTE_SHIELD_HEIGHT, 0);
    expect(
      boxes.some(
        (other) =>
          box.left < other.right &&
          box.right > other.left &&
          box.top < other.bottom &&
          box.bottom > other.top,
      ),
    ).toBe(false);
    for (const other of shields.slice(0, i).filter((shield) => shield.route === route)) {
      expect(Math.hypot(x - other.x, y - other.y)).toBeGreaterThanOrEqual(132);
    }
  }

  await page.keyboard.press('Escape');
  const layers = await openLayers(page);
  const transport = layers.getByRole('checkbox', { name: 'Autobahnen & Bahn' });
  await expect(transport).toBeChecked();
  await transport.uncheck();
  await page.keyboard.press('Escape');
  await openLegendSigns(page);
  await expect(primary).toBeVisible();
  await expect(highway).toHaveCount(0);
  await expect(rail).toHaveCount(0);
  expect(await page.evaluate(() => window.__atlas!.visibleRouteShields)).toEqual([]);

  // A new visit with no transport parameter reads the browser preference.
  await page.goto(url);
  await settled(page);
  await openLayers(page);
  await expect(transport).not.toBeChecked();
  await transport.check();
  await page.keyboard.press('Escape');
  await openLegendSigns(page);
  await expect(highway).toBeVisible();
});
