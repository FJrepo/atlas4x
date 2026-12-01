import { setHeaderLanguage } from './masthead';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WIDTH } from '../src/app/core/grid/grid';
import type { MetricData } from '../src/app/core/release/release';
import type { WonderFeature } from '../src/app/core/release/wonder-features';
import { computeViewshed } from '../src/app/eggs/riesenrad-viewshed';
import { tileBounds } from '../src/app/map/map-fit';

const releaseRoot = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releaseRoot);
const at: string | undefined = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).at
  : undefined;
const wonderFile = new URL(`${at}/tiles/wonder-features.json`, releaseRoot);
const wonders: WonderFeature[] = existsSync(wonderFile)
  ? JSON.parse(readFileSync(wonderFile, 'utf8'))
  : [];
const wheel = wonders.find(({ id }) => id === 'curated-wiener-riesenrad');
const screens = process.env['ATLAS_EGG_RR_SCREEN_DIR'];

test.skip(!wheel && !screens, 'Requires the Austria release with Wiener Riesenrad');

function watchLoads(page: Page) {
  const spin: string[] = [];
  const workers: string[] = [];
  const pageErrors: Error[] = [];
  page.on('request', (request) => {
    const match = new URL(request.url()).pathname.match(
      /\/assets\/landmarks\/(riesenrad-spin-\d+\.png)$/,
    );
    if (match) spin.push(match[1]);
  });
  page.on('worker', (worker) => workers.push(worker.url()));
  page.on('pageerror', (error) => pageErrors.push(error));
  return { spin, workers, pageErrors };
}

async function openAtlas(page: Page, theme: 'dark' | 'light', lang: 'en' | 'de', regional = false) {
  expect(wheel).toBeDefined();
  await page.addInitScript((theme) => {
    localStorage.setItem('atlas4x.theme', theme);
    localStorage.setItem('atlas4x.startHintDismissed', '1');
  }, theme);
  const { x, y } = wheel!.sites[0];
  await page.goto(`/?release=at&lang=${lang}${regional ? `&view=${x},${y},38` : ''}`);
  await expect
    .poll(() => page.evaluate(() => window.__atlas?.ready && window.__atlas.labelIdle))
    .toBe(true);
  const target = page.getByRole('button', { name: wheel!.name[lang], exact: true });
  await expect(target).toBeVisible();
  return target;
}

async function capture(page: Page, name: string) {
  if (!screens) return;
  mkdirSync(screens, { recursive: true });
  await page.screenshot({ path: join(screens, `${name}.png`), animations: 'disabled' });
}

async function point(target: ReturnType<Page['getByRole']>) {
  const box = (await target.boundingBox({ timeout: 5_000 }))!;
  return [box.x + box.width / 2, box.y + box.height / 2] as const;
}

async function captureSpin(page: Page, name: string, load: Promise<unknown>) {
  await load;
  if (!screens) return;
  // Frame zero matches the static sprite. Sample frames on either side of the half-turn.
  await page.waitForTimeout(300);
  await capture(page, `${name}-spin-a`);
  await page.waitForTimeout(250);
  await capture(page, `${name}-spin-b`);
}

async function expectHorizonAboveSheet(page: Page) {
  const read = (path: string) =>
    JSON.parse(readFileSync(new URL(`${at}/${path}.json`, releaseRoot), 'utf8'));
  const { q, r } = read('tiles/index');
  const { x, y, tile } = wheel!.sites[0];
  const mean = (read('tiles/elev.mean') as MetricData).values;
  const max = (read('tiles/elev.max') as MetricData).values;
  const view = computeViewshed({ observer: [x, y], observerTile: tile, q, r, mean, max })!;
  const bounds = tileBounds({ q, r }, view.tiles)!;
  const sheet = page.locator('.riesenrad-drawer');
  const map = page.locator('.map-space');
  const mapBox = (await map.boundingBox())!;
  const sheetBox = (await sheet.boundingBox())!;
  expect(mapBox.height).toBeGreaterThan(200);
  expect(mapBox.y + mapBox.height).toBeLessThanOrEqual(sheetBox.y);
  await expect
    .poll(() =>
      page.evaluate(
        ({ bounds: [west, south, east, north], mapBox, WIDTH }) => {
          const atlas = window.__atlas!;
          const { x, y, zoom } = atlas.view!;
          const { width, height } = atlas.viewport;
          const scale = zoom / WIDTH;
          return (
            width / 2 + (west - x) * scale >= mapBox.x &&
            width / 2 + (east - x) * scale <= mapBox.x + mapBox.width &&
            height / 2 + (y - north) * scale >= mapBox.y &&
            height / 2 + (y - south) * scale <= mapBox.y + mapBox.height
          );
        },
        { bounds, mapBox, WIDTH },
      ),
    )
    .toBe(true);
}

test.describe('Riesenrad on the night overview', () => {
  // This fitted overview leaves space for the wheel alongside Vienna's other landmarks.
  test.use({ viewport: { width: 1280, height: 900 } });

  test('single clicks open the card and three within the window play the overview atlas', async ({
    page,
  }) => {
    const loads = watchLoads(page);
    const target = await openAtlas(page, 'dark', 'en');
    const card = page.locator('app-wonder-card').filter({
      has: page.getByRole('heading', { name: wheel!.name.en, exact: true }),
    });
    const hint = page.getByRole('button', { name: 'Ever been right to the top?' });
    const result = page.getByRole('region', { name: 'View from the Ferris wheel' });
    expect(loads.spin).toEqual([]);
    await page.mouse.click(...(await point(target)));
    await expect(card).toBeVisible();
    await expect(hint).toHaveCount(0);
    await expect(result).toHaveCount(0);
    expect(loads.spin).toEqual([]);

    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);

    // Start the triple gesture from a fresh overview. The landmark layout can reflow
    // when the first inspector closes and give the wheel's space to a nearby label.
    const overviewTarget = await openAtlas(page, 'dark', 'en');
    const xy = await point(overviewTarget);
    await page.mouse.click(...xy);
    await page.mouse.click(...xy);
    await expect(result).toHaveCount(0);
    expect(loads.spin).toEqual([]);
    const spinResponse = page.waitForResponse(/riesenrad-spin-64\.png$/, { timeout: 5_000 });
    await page.mouse.click(...xy);
    await captureSpin(page, 'desktop-night-overview', spinResponse);
    await expect(result).toContainText(/From the top cabin you can see up to \d+ km away — .+\./);
    await expect(result).toContainText(/5 of \d+ visible municipal centres/);
    await expect(result.locator('.horizon-key')).toHaveText(
      'Mint-green tiles are visible from the cabin in the model.',
    );
    await expect(result.locator('#riesenrad-high-points + ul li').first()).toContainText(
      /≈ [\d,]+ m · \d+ km/,
    );
    await expect(page.locator('app-riesenrad-map .mark')).toHaveCount(8);
    await expect(result).toContainText('No buildings');
    await expect(
      result.getByRole('list', { name: 'Distant high points in view' }).getByRole('listitem'),
    ).toHaveCount(3);
    await expect(
      result.getByRole('list', { name: 'Places in view' }).getByRole('listitem'),
    ).toHaveCount(5);
    expect(loads.spin).toEqual(['riesenrad-spin-64.png']);
    await capture(page, 'desktop-night-overview-horizon');

    await result.getByRole('button', { name: 'Close the view' }).press('Enter');
    await expect(result).toHaveCount(0);
    await expect(page.locator('app-riesenrad-map')).toHaveCount(0);
    await expect(page.locator('#atlas-inspector .inspector-body')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await page.getByRole('combobox', { name: 'Search places' }).fill(wheel!.name.en);
    await page
      .getByRole('listbox')
      .getByRole('option', { name: /Wiener Riesenrad/ })
      .click();
    await expect(hint).toBeVisible();
    const workers = loads.workers.length;
    await hint.press('Enter');
    await expect(result).toBeVisible();
    expect(loads.workers.length).toBe(workers);
    expect(loads.pageErrors).toEqual([]);
    await setHeaderLanguage(page, 'de');
    const german = page.getByRole('region', { name: 'Aussicht vom Riesenrad' });
    await expect(german).toContainText(
      /Von der obersten Gondel siehst du bis zu \d+ km weit — bis .+\./,
    );
    await capture(page, 'desktop-night-overview-card-de');
  });
});

test.describe('Riesenrad in the phone light map', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    deviceScaleFactor: 2,
  });

  test('three taps on the same sprite load only the regional atlas', async ({ page }) => {
    const loads = watchLoads(page);
    const target = await openAtlas(page, 'light', 'en', true);
    const xy = await point(target);
    const result = page.getByRole('region', { name: 'View from the Ferris wheel' });
    expect(loads.spin).toEqual([]);
    const spinResponse = page.waitForResponse(/riesenrad-spin-160\.png$/, { timeout: 5_000 });
    await page.touchscreen.tap(...xy);
    await page.touchscreen.tap(...xy);
    await page.touchscreen.tap(...xy);
    await captureSpin(page, 'phone-light-regional', spinResponse);
    await expect(result).toContainText(/you can see up to \d+ km away — .+\./);
    await setHeaderLanguage(page, 'de');
    const german = page.getByRole('region', { name: 'Aussicht vom Riesenrad' });
    await expect(german).toContainText(/siehst du bis zu \d+ km weit — bis .+\./);
    await expect(german.getByRole('heading', { name: 'Hohe Punkte in Sicht' })).toBeVisible();
    await expect(german.getByRole('heading', { name: 'Orte in Sicht' })).toBeVisible();
    await expectHorizonAboveSheet(page);
    const cardBox = await page.locator('.riesenrad-drawer').boundingBox();
    expect(cardBox!.height).toBeLessThanOrEqual(844 * 0.35 + 1);
    const caption = page.locator('app-riesenrad-map .wheel');
    await expect(caption).toBeInViewport();
    await expect
      .poll(() =>
        caption.evaluate(
          (el, site) => {
            const box = el.getBoundingClientRect();
            const { view, viewport } = window.__atlas!;
            const x = viewport.width / 2 + ((site.x - view!.x) * view!.zoom) / 5000;
            const y = viewport.height / 2 + ((view!.y - site.y) * view!.zoom) / 5000;
            return Math.max(
              Math.abs((box.left + box.right) / 2 - x),
              Math.min(Math.abs(box.bottom - y), Math.abs(box.top - y)),
            );
          },
          { x: wheel!.sites[0].x, y: wheel!.sites[0].y },
        ),
      )
      .toBeLessThan(5);
    await expect.poll(() => page.evaluate(() => window.__atlas?.labelIdle)).toBe(true);
    expect(loads.spin).toEqual(['riesenrad-spin-160.png']);
    expect(loads.pageErrors).toEqual([]);
    await capture(page, 'phone-light-regional-horizon');
  });

  test('Tab and three distinct Enter presses reveal a readable result with reduced motion', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const loads = watchLoads(page);
    const target = await openAtlas(page, 'light', 'en', true);
    const result = page.getByRole('region', { name: 'View from the Ferris wheel' });
    await page.locator('.map-canvas').focus();
    await page.keyboard.press('Tab');
    await expect(target).toBeFocused();
    await expect(target).toHaveAccessibleDescription(/Press Enter three times/);
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(result).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(result).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(result).toBeFocused({ timeout: 1_500 });
    await expectHorizonAboveSheet(page);
    expect(loads.spin).toEqual([]);
    const axe = await new AxeBuilder({ page })
      .include('app-riesenrad-egg')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(axe.violations).toEqual([]);
    await capture(page, 'phone-light-regional-card');
    await page.keyboard.press('Tab');
    await expect(result.getByRole('button', { name: 'Close the view' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(result).toHaveCount(0);
  });
});

test('Escape cancels the wheel while elevation is pending on the unselected map', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let unblock!: () => void;
  const held = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  await page.route('**/tiles/elev.mean.json', async (route) => {
    await held;
    await route.continue();
  });
  const workers = watchLoads(page).workers;
  // The close-zoom art can already have the same elevation column in flight.
  const requested = page.waitForRequest('**/tiles/elev.mean.json');
  const response = page.waitForResponse('**/tiles/elev.mean.json');
  const target = await openAtlas(page, 'light', 'en', true);
  const pending = page.getByText('Calculating the view …', { exact: true });
  try {
    await target.focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press('Enter');
    await expect(pending).toHaveCount(1);
    await requested;
    expect(await page.evaluate(() => window.__atlas!.selected)).toBeNull();
    await page.keyboard.press('Escape');
    await expect(pending).toHaveCount(0);
  } finally {
    unblock();
  }
  await response;
  await expect(target).toBeFocused();
  await expect(page.getByRole('region', { name: 'View from the Ferris wheel' })).toHaveCount(0);
  expect(workers.some((url) => url.includes('riesenrad-viewshed'))).toBe(false);
});
