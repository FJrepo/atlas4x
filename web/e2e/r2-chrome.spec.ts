import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { center } from '../src/app/core/grid/grid';
import type { AdminUnit, TileIndex } from '../src/app/core/release/release';
import type {} from '../src/app/app';
import { openPhoneSearch, setHeaderLanguage } from './masthead';

const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const current = existsSync(aliases) ? JSON.parse(readFileSync(aliases, 'utf8')).at : undefined;
const release = new URL(`${current}/`, releases);
const installed = existsSync(new URL('explorer/municipality/units.json', release));

test.skip(!installed, 'Requires the installed Austria edition.');
test.use({ reducedMotion: 'reduce' });

test('phone edition, search and dock have room for labelled 44px controls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?release=at&lang=de&dev=1');
  const header = page.locator('.masthead');
  const edition = header.getByRole('button', { name: /^Ausgabe 16 \(2026\)/ });
  await expect(edition).toBeVisible();
  await expect(header.locator('select:visible')).toHaveCount(0);
  await expect(header.getByRole('button', { name: 'Wunder', exact: true })).toHaveText('Wunder');
  await expect(header.getByRole('button', { name: 'Ratgeber', exact: true })).toHaveText(
    'Ratgeber',
  );
  const controls = page.locator('.masthead button:visible, .lens-cluster nav > button');
  for (const control of await controls.all()) {
    const box = (await control.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  await expect(page.locator('.lens-menu-short')).toHaveText('Ansichten');
  const chromeHeight =
    (await header.boundingBox())!.height +
    (await page.locator('.bottom-bar').boundingBox())!.height;
  expect(chromeHeight).toBeLessThanOrEqual(194);

  await edition.click();
  const panel = page.locator('#vintage-details');
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText('Datenstand & Ausgabe');
  await expect(panel.locator('.current-edition')).toBeHidden();
  const picker = panel.getByRole('combobox', { name: 'Ausgabe wechseln' });
  await expect(picker).toHaveValue('');
  await expect(picker.locator('option').nth(1)).not.toHaveText(/\+rules-/);
  await panel.locator('.technical-edition summary').click();
  await expect(panel.locator('.current-edition dd')).toHaveText(current);
  await page.keyboard.press('Escape');
  await page.keyboard.press('/');
  await expect(header.getByRole('combobox', { name: 'Orte suchen' })).toBeFocused();
});

test('the settled map and a chosen place update the masthead in both languages', async ({
  page,
}) => {
  const units: AdminUnit[] = JSON.parse(readFileSync(new URL('admin/units.json', release), 'utf8'));
  const { q, r }: TileIndex = JSON.parse(
    readFileSync(new URL('tiles/index.json', release), 'utf8'),
  );
  const vienna = units.find(({ level, name }) => level === 'municipality' && name === 'Wien')!;
  const [x, y] = center(q[vienna.tile!], r[vienna.tile!]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?release=at&lang=en&benchmark');
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
  const brand = page.locator('.brand h1');
  const heading = page.locator('.header-location');
  await expect(brand).toHaveText('Austria');
  await expect(heading).toHaveCount(0);
  await page.evaluate(([x, y]) => window.__atlas?.setBenchmarkView?.({ x, y, zoom: 220 }), [x, y]);
  await expect(heading).toHaveText('Vienna');
  await expect.poll(() => page.evaluate(() => window.__atlas?.selected)).toBeNull();
  await setHeaderLanguage(page, 'de');
  await expect(heading).toHaveText('Wien');
  await openPhoneSearch(page);
  await page.getByRole('combobox', { name: 'Orte suchen' }).fill('Graz');
  await page.getByRole('option', { name: /^Graz · Gemeinde / }).click();
  await expect(heading).toHaveText('Graz');
  await page.evaluate(([x, y]) => window.__atlas?.setBenchmarkView?.({ x, y, zoom: 220 }), [x, y]);
  await expect(brand).toHaveText('Österreich');
  await expect(heading).toHaveText('Graz');
});

test('the long place title, search and edition fit together as the viewport changes', async ({
  page,
}) => {
  await page.goto('/?release=at&lang=de&tile=635_649&place=site:curated-wiener-riesenrad');
  await expect(page.locator('#inspector-place-heading')).toHaveText('Wiener Riesenrad');
  await expect(page.locator('app-tile-badge .sprite')).toHaveCSS(
    'background-image',
    /landmarks-64/,
  );
  await expect(page.locator('#inspector-tile-scope')).toHaveText('Kartenfeld 635_649');
  await page.getByRole('combobox', { name: 'Orte suchen' }).fill('Klagenfurt am Wörthersee');
  await page.getByRole('option', { name: /^Klagenfurt am Wörthersee · Gemeinde/ }).click();
  const place = page.locator('.header-location');
  await expect(place).toHaveText('Klagenfurt am Wörthersee');
  for (const width of [1440, 1600, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    // Serif ink can extend beyond its line box. Compare the actual layout with and without the clamp.
    const fits = await place.evaluate((label) => {
      const height = label.getBoundingClientRect().height;
      label.style.webkitLineClamp = 'unset';
      const fullHeight = label.getBoundingClientRect().height;
      label.style.removeProperty('-webkit-line-clamp');
      return fullHeight === height;
    });
    expect(fits, `full place name at ${width}px`).toBe(true);
    const header = page.getByRole('banner');
    await expect(header.locator('.release-details-button:visible')).toHaveCount(1);
    await expect(header.locator('.brand h1')).toHaveText('Österreich');
    if (width === 390) {
      const dock = await page.locator('.bottom-bar').boundingBox();
      expect((await header.boundingBox())!.height + dock!.height).toBeLessThanOrEqual(194);
    } else {
      const search = await header.getByRole('combobox').boundingBox();
      expect(search!.width).toBeGreaterThanOrEqual(320);
      expect(search!.width).toBeLessThanOrEqual(360);
    }
  }
});

test('a park uses its Wonders footprint, and selecting the same hex restores terrain', async ({
  page,
}) => {
  await page.goto('/?release=at&lang=en&place=site:park-donau-auen');
  const badge = page.locator('.tile-identity app-tile-badge');
  await expect(badge.locator('app-wonder-picture path')).toHaveAttribute('d', /^M/);
  const key = await page.locator('#inspector-tile-scope .tile-key').innerText();
  await page.goto(`/?release=at&lang=en&tile=${key}`);
  await expect(badge.locator('canvas')).toBeVisible();
  await expect(badge.locator('app-wonder-picture')).toHaveCount(0);
  await expect(page.locator('#inspector-tile-scope .tile-key')).toHaveText(key);
});

test('Cities scopes search and offers complete labels, cards and row actions', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?release=at&lang=de');
  const trigger = page.getByRole('button', { name: 'Städte', exact: true });
  await trigger.click();
  const cities = page.getByRole('dialog', { name: 'Städte' });
  await expect(cities.getByRole('status')).toContainText(
    /Städte · Suche in allen .*unabhängig vom Filter/,
  );
  await expect(cities.locator('.record-position')).toContainText('Rekord 1 von');
  const records = cities.locator('.record');
  await expect(records.first()).toBeInViewport({ ratio: 0.99 });
  await expect(records.nth(1)).not.toBeInViewport();
  await records.nth(1).focus();
  await expect(cities.locator('.record-position')).toContainText('Rekord 2 von');
  const search = cities.getByRole('searchbox');
  await search.fill('Klagenfurt am Wörthersee');
  const row = cities.locator('.city-row').filter({ hasText: 'Klagenfurt am Wörthersee' });
  await expect(row.locator('.open-cue')).toBeAttached();
  await expect(row.locator('strong')).toHaveCSS('white-space', 'normal');
  await expect(cities.getByRole('combobox')).toBeDisabled();
  const pin = cities.getByRole('button', {
    name: 'Auf der Karte zeigen · Klagenfurt am Wörthersee',
  });
  await expect(pin).toHaveCSS('width', '44px');
  const short = (await cities.boundingBox())!.height;
  expect(short).toBeLessThan(360);
  await row.press('Enter');
  await expect(trigger).toHaveClass(/current/);
  await expect(page.locator('app-city-panel h2')).toHaveText('Klagenfurt am Wörthersee');
});

test('Explorer and Wonders distinguish the open action from the map pin', async ({ page }) => {
  await page.goto('/?release=at&lang=en');
  const explorer = page.getByRole('button', { name: 'Explorer', exact: true });
  await explorer.click();
  await expect(explorer).toHaveAttribute('aria-expanded', 'true');
  const panel = page.locator('#atlas-explorer');
  await panel.getByRole('searchbox').fill('Abfalters');
  const row = panel.getByRole('row').filter({ hasText: 'Abfaltersbach' });
  await expect(row.locator('.open-cue')).toBeAttached();
  const map = row.getByRole('button', { name: /^Show on map · Abfaltersbach/ });
  await map.hover();
  await expect(map.locator('.pin-tooltip:popover-open')).toBeVisible();
  await panel.getByRole('button', { name: 'Close Explorer' }).click();

  const wonders = page.getByRole('button', { name: 'Wonders', exact: true });
  await wonders.click();
  const directory = page.getByRole('dialog', { name: 'Wonders' });
  const landmark = directory.locator('.feature-card').first();
  await expect(landmark.locator('.feature')).toContainText('Details');
  await landmark.locator('.feature-pin').click();
  await expect(page.locator('.map-canvas')).toBeFocused();
  await wonders.click();
  const unesco = directory
    .locator('.heritage li')
    .filter({ hasText: /Schönbrunn/u })
    .first();
  await expect(unesco.locator('.open-cue')).toBeAttached();
  await expect(unesco.getByRole('button', { name: /^Show on map · / })).toBeVisible();
  await unesco.locator('.row-main').click();
  await expect(page.locator('app-tile-inspector h2').first()).toContainText(/Schönbrunn/u);
});
