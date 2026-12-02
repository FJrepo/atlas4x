import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import type { Manifest } from '../src/app/core/release/release';
import { chooseLens, openLayers } from './legend';

const aliases = new URL('../../data/releases/aliases.json', import.meta.url);
const at: string | undefined = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).at
  : undefined;
const manifestPath = new URL(`${at ?? 'missing'}/manifest.json`, aliases);
const manifest: Manifest | undefined = existsSync(manifestPath)
  ? JSON.parse(readFileSync(manifestPath, 'utf8'))
  : undefined;
const needs = (...files: string[]) =>
  test.skip(
    !manifest || files.some((file) => !Object.hasOwn(manifest.files, file)),
    'Requires the published paths being exercised',
  );
const needsFragments = () => {
  test.skip(!manifest?.extensions?.mapView, 'Requires a release with map-view summaries');
  needs('tiles/fragments.json');
};
const graz = 'AT:gem:2026:60101';
const carinthia = 'AT:state:2026:2';
const loaded = (page: Page) =>
  expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);

async function abortOnce(page: Page, pattern: string) {
  let attempts = 0;
  await page.route(pattern, (route) => (++attempts === 1 ? route.abort() : route.continue()));
  return () => attempts;
}

test('blocking the entry bundle leaves usable German and English recovery links', async ({
  page,
}) => {
  const bundle = '**/main-*.js';
  await page.route(bundle, (route) => route.abort());
  const failed = page.waitForEvent('requestfailed', (request) =>
    /\/main-.*\.js$/.test(request.url()),
  );
  await page.goto('/?release=mock-0.1');
  await failed;
  const reload = page.getByRole('link', { name: 'Reload', exact: true });
  // The recovery text waits 8 s so a slow but healthy start never shows it.
  await expect(page.getByText('Atlas4X could not load.')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Atlas4X konnte nicht geladen werden.')).toBeVisible();
  await expect(reload).toBeVisible();
  await expect(page.getByRole('link', { name: 'Neu laden', exact: true })).toBeVisible();
  await page.unroute(bundle);
  await reload.click();
  await loaded(page);
  await expect(reload).toHaveCount(0);
});

test('a slow but healthy entry bundle never shows the recovery text', async ({ page }) => {
  const bundle = '**/main-*.js';
  await page.route(bundle, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    await route.continue();
  });
  await page.goto('/?release=mock-0.1');
  const recovery = page.locator('app-root > .boot-recovery');
  for (let i = 0; i < 5; i++) {
    if ((await recovery.count()) === 0) break;
    await expect(recovery).toBeHidden();
    await page.waitForTimeout(500);
  }
  await loaded(page);
  await expect(page.getByText('Atlas4X could not load.')).toHaveCount(0);
});

for (const [lang, message, label] of [
  ['en', 'The map controls could not load.', 'Reload'],
  ['de', 'Die Kartensteuerung konnte nicht geladen werden.', 'Neu laden'],
]) {
  test(`gesture chunk failure stops buffering and offers reload in ${lang}`, async ({ page }) => {
    const browser = new URL('../dist/e2e/browser/', import.meta.url);
    const sourceMap = readdirSync(browser)
      .filter((name) => name.startsWith('chunk-') && name.endsWith('.js.map'))
      .find((name) => {
        const { sources } = JSON.parse(readFileSync(new URL(name, browser), 'utf8'));
        return sources.some((source: string) => source.endsWith('/map/viewport-camera.ts'));
      });
    expect(sourceMap, 'gesture module must be a separate chunk').toBeDefined();
    const chunk = `**/${sourceMap!.slice(0, -'.map'.length)}`;
    let fail!: () => void;
    const held = new Promise<void>((resolve) => (fail = resolve));
    await page.route(chunk, async (route) => {
      await held;
      await route.abort();
    });
    const canvas = page.locator('.map-canvas canvas');
    const wheelAllowed = () =>
      canvas.evaluate((el) =>
        el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true })),
      );
    try {
      await page.goto(`/?release=mock-0.1&lang=${lang}`, { waitUntil: 'domcontentloaded' });
      await expect
        .poll(() => page.evaluate(() => window.__atlas?.renderedFrames ?? 0))
        .toBeGreaterThan(0);
      expect(await wheelAllowed()).toBe(false);
    } finally {
      fail();
    }
    await expect(page.getByRole('alert').filter({ hasText: message })).toBeVisible();
    const reload = page.getByRole('button', { name: label, exact: true });
    await expect(reload).toBeVisible();
    expect(await wheelAllowed()).toBe(true);

    await page.unroute(chunk);
    const recovered = page.waitForResponse(
      (response) => response.url().endsWith(sourceMap!.slice(0, -'.map'.length)) && response.ok(),
    );
    await reload.click();
    await recovered;
    await loaded(page);
    await expect(reload).toHaveCount(0);
    const zoom = await page.evaluate(() => window.__atlas!.view!.zoom);
    await canvas.hover();
    await expect(async () => {
      await page.mouse.wheel(0, -160);
      expect(await page.evaluate(() => window.__atlas!.view!.zoom)).toBeGreaterThan(zoom);
    }).toPass();
  });
}

test.describe('installed Austria release', () => {
  test.skip(!manifest, 'Requires the published Austria release');

  for (const path of ['/', '/?release=at']) {
    test(`an interrupted alias lookup still opens Austria from ${path}`, async ({ page }) => {
      const attempts = await abortOnce(page, '**/releases/aliases.json');
      await page.goto(path);
      await loaded(page);
      expect(await page.evaluate(() => window.__atlas!.releaseId)).toBe(at);
      expect(attempts()).toBe(2);
    });
  }

  for (const param of ['region', 'place']) {
    test(`an interrupted fragment read can recover a shared ${param} outline`, async ({ page }) => {
      needsFragments();
      const attempts = await abortOnce(page, '**/tiles/fragments.json');
      const id = param === 'region' ? carinthia : graz;
      const query = new URLSearchParams({ release: 'at', [param]: id, lang: 'en' });
      if (param === 'place') {
        query.set('explorer', 'municipality');
        query.set('unit', graz);
      }
      await page.goto('/?' + query);
      await loaded(page);
      if (param === 'place') {
        await expect(page.locator('#atlas-explorer').getByRole('row').nth(1)).toBeVisible();
      }
      const before = await page.evaluate(() => window.__atlas!.view!.zoom);
      await expect(page.getByRole('alert')).toContainText('tiles/fragments.json');
      await expect(page.locator('.area-open')).toHaveCount(0);
      expect(new URL(page.url()).searchParams.get(param)).toBe(id);
      if (param === 'region') {
        await chooseLens(page, 'Population');
        expect(new URL(page.url()).searchParams.get(param)).toBe(id);
      }
      await page.getByRole('button', { name: 'Try again' }).click();
      if (param === 'region')
        expect(await page.evaluate(() => window.__atlas!.lens)).toBe('population');
      await expect(page.getByRole('alert')).toHaveCount(0);
      if (param === 'region') await expect(page.locator('.area-open')).toContainText('Carinthia');
      else
        await expect(page.getByRole('complementary', { name: 'Tile inspector' })).toContainText(
          'Graz',
        );
      await expect
        .poll(() => page.evaluate(() => window.__atlas!.view!.zoom))
        .toBeGreaterThan(before);
      expect(attempts()).toBe(2);
    });
  }

  for (const place of [null, 'lake:Wörthersee', 'site:curated-wiener-riesenrad']) {
    test(`opens ${place ?? 'the overview'} before requesting administrative fragments`, async ({
      page,
    }) => {
      needsFragments();
      if (place?.startsWith('lake:')) needs('features/lakes.json');
      if (place?.startsWith('site:')) {
        needs('tiles/wonder-features.json');
        const wonders: { id: string }[] = JSON.parse(
          readFileSync(new URL('tiles/wonder-features.json', manifestPath), 'utf8'),
        );
        test.skip(
          !wonders.some(({ id }) => id === place.slice(5)),
          'Requires the published Riesenrad site',
        );
      }
      let startedAfterFirstFrame = false;
      await page.route(
        '**/tiles/fragments.json',
        async (route) => {
          startedAfterFirstFrame = await page.evaluate(
            () => (window.__atlas?.renderedFrames ?? 0) > 0,
          );
          await route.abort();
        },
        { times: 1 },
      );
      const query = new URLSearchParams({ release: 'at' });
      if (place) query.set('place', place);
      await page.goto('/?' + query);
      await loaded(page);
      if (place)
        await expect(page.getByRole('complementary', { name: 'Tile inspector' })).toBeVisible();
      await expect.poll(() => startedAfterFirstFrame).toBe(true);
      await expect(page.getByRole('alert')).toHaveCount(0);
    });
  }

  test('City View opens core cards before structure and clears column errors on recovery', async ({
    page,
  }) => {
    needs('explorer/municipality/birthplace.unknown.share.json');
    let attempts = 0;
    let interrupt!: () => void;
    const held = new Promise<void>((resolve) => {
      interrupt = resolve;
    });
    await page.route('**/explorer/municipality/birthplace.unknown.share.json', async (route) => {
      if (++attempts === 1) {
        await held;
        await route.abort();
      } else await route.continue();
    });
    await page.goto('/?' + new URLSearchParams({ release: 'at', city: graz }));
    const profile = page.locator('app-city-panel');
    await expect(profile.getByRole('tab', { name: 'Overview' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(profile.getByRole('tabpanel')).toContainText('Population');
    await expect.poll(() => attempts).toBe(1);
    interrupt();
    await expect(profile.getByRole('alert')).toContainText('Could not load edition file');
    await expect(profile.getByRole('tabpanel')).toContainText('Population');
    await profile.getByRole('tab', { name: 'Population' }).click();
    await expect(profile.getByRole('tabpanel')).toContainText('Generations');
    await expect(profile.getByRole('tabpanel')).toContainText('Origins');
    await profile.getByRole('tab', { name: 'Overview' }).click();
    await expect(profile.getByRole('alert')).toHaveCount(0);
    expect(attempts).toBe(2);
  });

  test('the line catalogue recovers within the first view', async ({ page }) => {
    needs('lines-lod.json');
    test.skip(!manifest?.extensions?.mapView, 'Requires a release with a spatial line index');
    const attempts = await abortOnce(page, '**/lines-lod.json');
    await page.goto('/?release=at&benchmark&view=4734080,2677070,42');
    await loaded(page);
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const map = window.__atlas!;
            return map.lineIdle && (map.lineChunks?.visible.length ?? 0) > 0;
          }),
        { timeout: 15_000 },
      )
      .toBe(true);
    expect(attempts()).toBe(2);
  });

  test('visible line chunks recover from a failed geometry worker script', async ({ page }) => {
    needs('lines-lod.json');
    test.skip(!manifest?.extensions?.mapView, 'Requires a release with a spatial line index');
    const browser = new URL('../dist/e2e/browser/', import.meta.url);
    const sourceMap = readdirSync(browser)
      .filter((name) => name.startsWith('worker-') && name.endsWith('.js.map'))
      .find((name) => {
        const { sources } = JSON.parse(readFileSync(new URL(name, browser), 'utf8'));
        return sources.some((source: string) => source.endsWith('/line-geometry.worker.ts'));
      });
    expect(sourceMap, 'line geometry must use a separate worker').toBeDefined();
    const attempts = await abortOnce(page, `**/${sourceMap!.slice(0, -'.map'.length)}`);
    await page.goto('/?release=at&benchmark&view=4734080,2677070,42');
    await loaded(page);
    await expect.poll(attempts).toBeGreaterThan(1);
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const map = window.__atlas!;
            const lines = map.lineChunks;
            return map.lineIdle && !!lines?.visible.length && lines.missing.length === 0;
          }),
        { timeout: 15_000 },
      )
      .toBe(true);
  });

  test('the park tint retries an interrupted metric while Wonders stays enabled', async ({
    page,
  }) => {
    needs('tiles/protected.nationalpark.json');
    const attempts = await abortOnce(page, '**/tiles/protected.nationalpark.json');
    const recovery = page.waitForResponse(
      (response) => response.url().endsWith('/tiles/protected.nationalpark.json') && response.ok(),
    );
    await page.goto('/?release=at&wonders=1');
    await loaded(page);
    await recovery;
    expect(attempts()).toBe(2);
    await expect(
      (await openLayers(page)).getByRole('checkbox', { name: 'Wonders on the map' }),
    ).toBeChecked();
  });

  test('terrain detail retries an interrupted forest column at close zoom', async ({ page }) => {
    needs('tiles/forest.share.json');
    const attempts = await abortOnce(page, '**/tiles/forest.share.json');
    const recovery = page.waitForResponse(
      (response) => response.url().endsWith('/tiles/forest.share.json') && response.ok(),
    );
    await page.goto('/?release=at&view=4734080,2677070,200');
    await loaded(page);
    await recovery;
    expect(attempts()).toBe(2);
  });

  test('settlement chips retry an interrupted municipality metric', async ({ page }) => {
    needs('explorer/municipality/workplace.total.json');
    const attempts = await abortOnce(page, '**/explorer/municipality/workplace.total.json');
    await page.goto('/?release=at&view=4734080,2677070,200');
    await loaded(page);
    await expect
      .poll(() => page.evaluate(() => window.__atlas!.visibleBannerChips.length))
      .toBeGreaterThan(0);
    expect(attempts()).toBe(2);
  });

  test('total-yield badges recover from an interrupted input without an unhandled rejection', async ({
    page,
  }) => {
    needs('tiles/yield.food.json');
    const attempts = await abortOnce(page, '**/tiles/yield.food.json');
    const errors: Error[] = [];
    page.on('pageerror', (error) => errors.push(error));
    await page.goto('/?release=at&lens=yields&view=4734080,2677070,90');
    await loaded(page);
    await expect
      .poll(() => page.evaluate(() => window.__atlas!.yieldPips.tokens))
      .toBeGreaterThan(0);
    expect(attempts()).toBe(2);
    expect(errors).toEqual([]);
  });
});

test('Explorer keeps rows and identifies the interrupted column as a fetch error', async ({
  page,
}) => {
  let attempts = 0;
  let resume!: () => void;
  const held = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route('**/explorer/municipality/gdp.total.json', async (route) => {
    if (++attempts === 1) await route.abort();
    else {
      await held;
      await route.continue();
    }
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(
    '/?release=mock-0.1&explorer=municipality&sort=gdp.total&scatter=1&x=gdp.total&y=built.share',
  );
  const panel = page.locator('#atlas-explorer');
  await expect(panel.getByRole('alert')).toContainText('Could not load edition file');
  await expect(panel.getByRole('row').nth(1)).toBeVisible();
  expect(new URL(page.url()).searchParams.get('sort')).toBe('gdp.total');
  expect(new URL(page.url()).searchParams.get('x')).toBe('gdp.total');
  await panel.getByRole('button', { name: 'Reload' }).click();
  try {
    await expect.poll(() => attempts).toBe(2);
    await expect(panel.getByRole('row').nth(1)).toBeVisible();
  } finally {
    resume();
  }
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await expect(panel.locator('.chart canvas')).toBeVisible();
});

test('restoring the WebGL context submits a fresh map frame without a camera move', async ({
  page,
}) => {
  await page.goto('/?release=mock-0.1&relief=0&wonders=0');
  await loaded(page);
  await expect.poll(() => page.evaluate(() => window.__atlas!.lineIdle)).toBe(true);
  const restored = await page
    .locator('.map-canvas canvas')
    .evaluate(async (canvas: HTMLCanvasElement) => {
      const ext = canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
      const lost = new Promise<void>((resolve) =>
        canvas.addEventListener('webglcontextlost', () => resolve(), { once: true }),
      );
      ext.loseContext();
      await lost;
      const frames = window.__atlas!.renderedFrames;
      const ready = new Promise<void>((resolve) =>
        canvas.addEventListener('webglcontextrestored', () => resolve(), { once: true }),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      ext.restoreContext();
      await ready;
      return frames;
    });
  await expect
    .poll(() => page.evaluate(() => window.__atlas!.renderedFrames))
    .toBeGreaterThan(restored);
});
