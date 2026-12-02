import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { TileIndex } from '../src/app/core/release/release';
import type { WonderFeature } from '../src/app/core/release/wonder-features';

const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const edition: string | undefined = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).at
  : undefined;
const features = new URL(`${edition}/tiles/wonder-features.json`, releases);
const screenshots = process.env['ATLAS_WONDERS_SCREEN_DIR'];

test.use({ locale: 'de-AT', reducedMotion: 'reduce' });
test.skip(!existsSync(features), 'Requires the Austrian release with wonder features.');

async function openIndex(page: Page, theme: 'dark' | 'light', beforeOpen?: () => void) {
  await page.addInitScript((value) => localStorage.setItem('atlas4x.theme', value), theme);
  await page.goto('/?release=at');
  const trigger = page.getByRole('button', { name: 'Wunder', exact: true });
  await expect(trigger).toBeEnabled();
  beforeOpen?.();
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Wunder', exact: true });
  // Wait for the actual national park share and the measured footprint, not just the shell.
  await expect(dialog.locator('.record .park app-wonder-picture path')).toBeAttached();
  return { trigger, dialog, search: dialog.getByRole('searchbox'), body: dialog.locator('.body') };
}

async function capture(page: Page, name: string) {
  if (!screenshots) return;
  mkdirSync(screenshots, { recursive: true });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.screenshot({ path: join(screenshots, `b-${name}.png`), animations: 'disabled' });
}

test('Details opens the named wonder and expands its card, while the pin focuses the map', async ({
  page,
}) => {
  const { trigger, dialog, search } = await openIndex(page, 'dark');
  const name = 'Festung Hohensalzburg';
  await search.fill(name);
  const details = dialog.getByRole('button', { name: /^Festung Hohensalzburg /u });
  const pin = dialog.getByRole('button', { name: `Auf der Karte zeigen · ${name}`, exact: true });
  await details.click();
  const inspector = page.locator('#atlas-inspector');
  const card = inspector
    .locator('app-wonder-card')
    .filter({ has: page.getByRole('heading', { name, exact: true, level: 3 }) });
  await expect(inspector.getByRole('heading', { level: 2 })).toHaveText(name);
  await expect(card.locator('details')).toHaveAttribute('open', '');
  await expect(inspector.locator('.inspector-body')).toBeFocused();
  const tile = await page.evaluate(() => window.__atlas!.selected);
  await card.locator('summary').click();
  await expect(card.locator('details')).not.toHaveAttribute('open');
  await trigger.click();
  await details.click();
  await expect(card.locator('details')).toHaveAttribute('open', '');
  await trigger.click();
  await pin.click();
  await expect(inspector.getByRole('heading', { level: 2 })).toHaveText(name);
  await expect(card.locator('details')).not.toHaveAttribute('open');
  await expect(page.locator('.map-canvas')).toBeFocused();
  expect(await page.evaluate(() => window.__atlas!.selected)).toBe(tile);
});

for (const [name, width, height, theme] of [
  ['desk-dark', 1440, 900, 'dark'],
  ['desk-light', 1440, 900, 'light'],
  ['phone-dark', 390, 844, 'dark'],
] as const) {
  test.describe(name, () => {
    test.use({ viewport: { width, height } });

    test('records, collection, search and empty state', async ({ page }) => {
      const { trigger, dialog, search, body } = await openIndex(page, theme);
      await expect(search).toBeFocused();
      const records = dialog.locator('.record');
      await expect(records).toHaveCount(5);
      await expect(records.locator('.record-action')).toHaveText(
        Array(5).fill('Auf der Karte zeigen ›'),
      );
      await expect(dialog.locator('.with-model .model summary')).toContainText(
        /Im 5-km-Raster: ≈ [\d.]+ m/,
      );
      await expect(records.nth(3)).toContainText('1.857 km²');
      await expect(records.nth(3)).toContainText('Kärnten · Salzburg · Tirol');
      await expect(dialog.locator('.feature strong').first()).toHaveText('Stephansdom');
      await expect(
        dialog.locator('.feature').filter({ hasText: 'Großvenediger' }),
      ).not.toContainText(/\d[\d.]* m\b/);
      await expect(dialog.locator('.parks .row-main').nth(1)).toHaveAccessibleName(
        /^Kalkalpen Oberösterreich .*208 km²/,
      );
      await expect(dialog.getByText('1 Stätte', { exact: true })).toHaveCount(0);
      if (width === 390) {
        const strip = dialog.locator('.records');
        await expect(strip).toHaveCSS('scroll-snap-type', 'x mandatory');
        const widths = await strip.evaluate((el) => ({
          viewport: el.clientWidth,
          content: el.scrollWidth,
          card: el.firstElementChild!.clientWidth,
        }));
        expect(widths.content).toBeGreaterThan(widths.viewport);
        expect(widths.card / widths.viewport).toBeGreaterThan(0.85);
        expect(widths.card / widths.viewport).toBeLessThan(0.99);
        await expect(dialog.locator('.record-position')).toHaveText('1 / 5');
        await strip.evaluate((el) => {
          el.scrollLeft = el.firstElementChild!.clientWidth;
        });
        await expect(dialog.locator('.record-position')).toHaveText('2 / 5');
        await strip.evaluate((el) => {
          el.scrollLeft = 0;
        });
        await expect(dialog.locator('.feature .reason').first()).toBeHidden();
      }
      await capture(page, name);

      await body.evaluate((el) => (el.scrollTop = 560));
      await capture(page, `${name}-scroll`);
      await page.keyboard.press('Escape');
      await expect(page.locator('app-wonders-index')).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await trigger.press('Enter');
      await expect(search).toBeFocused();
      await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(560);
      if (theme === 'dark') {
        await search.evaluate((el) => el.blur());
        await body.evaluate((el) => (el.scrollTop = 1150));
        await capture(page, `${name}-scroll2`);
      }

      const query = theme === 'light' ? 'burg' : 'see';
      await search.pressSequentially(query);
      if (query === 'see') await expect(dialog.getByRole('status')).toHaveText('10 Treffer');
      await expect(records).toHaveCount(0);
      await expect(dialog.getByRole('heading', { name: /^Große Wahrzeichen/ })).toHaveCount(0);
      await capture(page, `${name}-filter${theme === 'light' ? '-light' : ''}`);

      await search.press('Control+a');
      await search.pressSequentially('xyz');
      await expect(dialog.getByText('Kein Wunder gefunden')).toBeVisible();
      if (name === 'desk-dark') await capture(page, `${name}-empty`);
      await page.keyboard.press('Escape');
      await expect(page.locator('app-wonders-index')).toHaveCount(0);
      await trigger.press('Enter');
      await expect(search).toHaveValue('xyz');
      await dialog.getByRole('button', { name: 'Filter zurücksetzen' }).press('Enter');
      await expect(search).toBeFocused();
      await expect(search).toHaveValue('');
      await expect(records).toHaveCount(5);
    });
  });
}

test('loads the index sheets on demand and fits the phone record art', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requests: string[] = [];
  page.on('request', (request) => requests.push(new URL(request.url()).pathname));
  const { dialog, search } = await openIndex(page, 'dark', () => {
    expect(requests.filter((url) => url.startsWith('/assets/wonders/'))).toEqual([]);
  });

  const sprite = (selector: string) => dialog.locator(`${selector} app-wonder-picture .sprite`);
  const records = sprite('.record');
  const peak = records.first();
  const limes = records.last();
  await expect(peak).toHaveCSS('background-image', /assets\/landmarks\/landmarks-160\.png/);
  await expect(limes).toHaveCSS('background-image', /assets\/wonders\/wonders-160\.png/);
  for (const picture of [peak, limes]) {
    const bounds = await picture.evaluate((el) => {
      const stage = el.closest('.stage')!;
      const frame = el.getBoundingClientRect();
      const rect = stage.getBoundingClientRect();
      return {
        height: frame.height,
        above: frame.top - rect.top,
        below: rect.bottom - frame.bottom,
      };
    });
    expect(bounds.height).toBeGreaterThan(75);
    expect(bounds.above).toBeGreaterThanOrEqual(1);
    expect(bounds.below).toBeGreaterThanOrEqual(1);
  }

  const featured = dialog.locator('.feature').filter({ hasText: 'Stephansdom' }).locator('.sprite');
  await expect(featured).toHaveCSS('background-image', /assets\/landmarks\/landmarks-160\.png/);
  const wachau = dialog
    .locator('.heritage .row-main')
    .filter({ hasText: 'Wachau' })
    .locator('.sprite');
  await expect(wachau).toHaveCSS('background-image', /assets\/wonders\/wonders-64\.png/);
  await search.fill('Wachau');
  await expect(sprite('.row-main')).toHaveCSS(
    'background-image',
    /assets\/wonders\/wonders-64\.png/,
  );
  await search.fill('Eggenberg Castle');
  await expect(sprite('.row-main')).toHaveCSS(
    'background-image',
    /assets\/landmarks\/landmarks-64\.png/,
  );
  const palace = await sprite('.row-main').evaluate(
    (el) => getComputedStyle(el).backgroundPosition,
  );
  await search.fill('Stadt Graz');
  await expect(sprite('.row-main')).not.toHaveCSS('background-position', palace);
  expect(requests).toContain('/assets/wonders/wonders-64.png');
  expect(requests).toContain('/assets/wonders/wonders-160.png');
});

test('explains the model and visits a matching World Heritage location', async ({ page }) => {
  const { dialog, search, trigger } = await openIndex(page, 'dark');
  const explanation = dialog.locator('.model details');
  await explanation.locator('summary').press('Enter');
  await expect(explanation).toHaveAttribute('open', '');
  await expect(explanation).toContainText('EGM2008');
  await expect(explanation).toContainText('Copernicus GLO-30');

  const property = (JSON.parse(readFileSync(features, 'utf8')) as WonderFeature[]).find(
    ({ id }) => id === 'unesco-1608ter',
  )!;
  const site = property.sites.find(({ name }) => name.de.includes('Wallsee'))!;
  expect(site.tile).not.toBe(property.sites[0].tile);
  const { q, r }: Pick<TileIndex, 'q' | 'r'> = JSON.parse(
    readFileSync(new URL(`${edition}/tiles/index.json`, releases), 'utf8'),
  );
  const selectedTile = new RegExp(`[?&]tile=${q[site.tile]}_${r[site.tile]}(?:&|$)`);
  const disclosure = dialog.getByRole('button', { name: /^25 Standorte · Donaulimes/ });
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await disclosure.press('Enter');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  await expect(disclosure.locator('app-disclosure-chevron')).toHaveCSS('rotate', '180deg');
  await dialog.getByRole('button', { name: site.name.de, exact: true }).press('Enter');
  await expect(page.locator('app-wonders-index')).toHaveCount(0);
  await expect(page).toHaveURL(selectedTile);

  await trigger.press('Enter');
  await search.fill('Wallsee');
  await expect(dialog.getByRole('status')).toHaveText('1 Treffer');
  await expect(dialog.getByText('Standort: ' + site.name.de)).toBeVisible();
  await dialog.getByRole('button', { name: /^Donaulimes/ }).press('Enter');
  await expect(page.locator('app-wonders-index')).toHaveCount(0);
  await expect(page).toHaveURL(selectedTile);
});
