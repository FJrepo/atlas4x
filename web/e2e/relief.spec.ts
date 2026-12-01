import { openLayers, openLegendSigns } from './legend';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';

const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const id: string | undefined = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).at
  : undefined;
const reliefIndex = new URL(`${id}/relief/index.json`, releases);
const available = !!id && existsSync(reliefIndex);
const hasLayers = available && !!JSON.parse(readFileSync(reliefIndex, 'utf8')).layers;
const screens = process.env['ATLAS_RELIEF_SCREEN_DIR'];

/** Relief test views, specified by EPSG:3035 centre and CSS pixels per hex. */
const VIEWS = [
  { name: 'overview', view: '' },
  { name: 'tyrol', view: '4426257,2685033,48' },
  { name: 'hohe-tauern', view: '4525730,2665993,110' },
  { name: 'salzkammergut', view: '4595746,2723041,60' },
  { name: 'vienna-basin', view: '4801889,2790163,60' },
  { name: 'neusiedler-see', view: '4825864,2769333,60' },
] as const;

const prepared = new WeakSet<Page>();

async function open(
  page: Page,
  query: string,
  options: { locale?: 'de' | 'en'; theme?: 'dark' | 'light' } = {},
) {
  if (!prepared.has(page)) {
    prepared.add(page);
    await page.addInitScript(
      ([locale, theme]) => {
        Object.defineProperty(navigator, 'language', { get: () => locale });
        localStorage.setItem('atlas4x.theme', theme);
        // The time of the first map frame, to check that relief requests come after it.
        const watch = () => {
          if ((window.__atlas?.renderedFrames ?? 0) > 0) {
            (window as unknown as { firstFrameAt: number }).firstFrameAt = performance.now();
          } else requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
      },
      [options.locale ?? 'en', options.theme ?? 'dark'] as const,
    );
  }
  await page.goto(`/?release=${query}`);
  await expect
    .poll(() => page.evaluate(() => !!window.__atlas?.ready && window.__atlas.renderedFrames > 0), {
      timeout: 20_000,
    })
    .toBe(true);
}

async function reliefIdle(page: Page) {
  await expect
    .poll(() => page.evaluate(() => !!(window.__atlas?.relief?.idle && window.__atlas.lineIdle)), {
      timeout: 30_000,
    })
    .toBe(true);
}

const reliefStatus = (page: Page) => page.evaluate(() => window.__atlas!.relief);
const reliefRequests = (page: Page) =>
  page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter(({ name }) => new URL(name).pathname.includes('/relief/'))
      .map(({ name, startTime }) => ({
        path: decodeURIComponent(new URL(name).pathname).replace(/^\/releases\/[^/]+\//, ''),
        startTime,
      })),
  );

test.describe('relief on the Austria release', () => {
  test.skip(!available, 'Requires the published Austria release with the relief extension');
  test.use({ viewport: { width: 1600, height: 1000 } });

  test('loads after the first frame: the shade at the overview, normals and AO only for the visible tiles', async ({
    page,
  }) => {
    // This overview stays below the dynamic lighting threshold with the compact legend.
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page, 'at');
    await reliefIdle(page);
    const firstFrameAt = await page.evaluate(
      () => (window as unknown as { firstFrameAt: number }).firstFrameAt,
    );
    const overview = await reliefRequests(page);
    expect(overview.length).toBeGreaterThan(1);
    for (const { startTime } of overview) expect(startTime).toBeGreaterThan(firstFrameAt);
    expect(overview.map(({ path }) => path)).toContain('relief/index.json');
    // The overview draws only the light outside relief, from the small baked shade of the coarsest level.
    const tiles = overview.map(({ path }) => path).filter((path) => path !== 'relief/index.json');
    expect(tiles.every((path) => /^relief\/2\/\d+_\d+\.webp$/.test(path))).toBe(true);
    expect(await reliefStatus(page)).toMatchObject({
      mode: 'shade',
      level: 2,
      insideStrength: 0,
      visible: true,
    });

    // Tyrol at 48 px per hex: level 1 with lighting layers, only the tiles in view.
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto('/?release=at&view=4426257,2685033,48');
    await reliefIdle(page);
    const status = (await reliefStatus(page))!;
    expect(status).toMatchObject({ level: 1, mode: hasLayers ? 'dynamic' : 'shade', failed: 0 });
    expect(status.insideStrength).toBeGreaterThan(0.8);
    expect(status.textureBytes).toBeLessThanOrEqual(24 * 1024 * 1024);
    const tyrol = (await reliefRequests(page)).map(({ path }) => path);
    const prefix = hasLayers ? 'relief/normal/1/' : 'relief/1/';
    const fetched = tyrol.filter((path) => path.startsWith(prefix));
    expect(fetched.length).toBe(status.wanted);
    // A 1600 × 1000 px view at 48 px per hex spans 167 × 104 km: at most 3 × 2 tiles of 102.4 km.
    expect(fetched.length).toBeLessThanOrEqual(6);
    expect(
      tyrol.some((path) => path.startsWith('relief/0/') || path.startsWith('relief/normal/0/')),
    ).toBe(false);
    if (hasLayers)
      expect(tyrol.filter((path) => path.startsWith('relief/ao/1/'))).toHaveLength(fetched.length);
  });

  test('the Relief toggle hides and restores the layer and persists the choice', async ({
    page,
  }) => {
    await open(page, 'at&view=4525730,2665993,110');
    await reliefIdle(page);
    const canvas = page.locator('.map-canvas canvas');
    const withRelief = await canvas.screenshot();
    const toggle = (await openLayers(page)).getByRole('checkbox', { name: 'Relief' });
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await reliefStatus(page))?.visible).toBe(false);
    await expect.poll(async () => (await canvas.screenshot()).equals(withRelief)).toBe(false);
    await expect(page.locator('.relief-light-trigger')).toHaveCount(0);
    await page.reload();
    await expect(
      (await openLayers(page)).getByRole('checkbox', { name: 'Relief' }),
    ).not.toBeChecked();
    await page.waitForTimeout(1500);
    expect(await reliefStatus(page)).toBeNull();
    await (await openLayers(page)).getByRole('checkbox', { name: 'Relief' }).check();
    await reliefIdle(page);
    expect(await reliefStatus(page)).toMatchObject({ visible: true });
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`lights the ${theme} map with its preset and offers the other lights`, async ({
      page,
    }) => {
      test.skip(!hasLayers, 'The installed relief has no lighting layers');
      await open(page, 'at&view=4426257,2685033,48', {
        theme,
        locale: theme === 'dark' ? 'en' : 'de',
      });
      await reliefIdle(page);
      expect((await reliefStatus(page))!.preset).toBe(theme === 'dark' ? 'night' : 'day');
      const trigger = (await openLayers(page)).locator('.relief-light-trigger');
      await expect(trigger).toHaveAttribute(
        'aria-label',
        theme === 'dark' ? 'Light · Match the map' : 'Licht · Wie die Karte',
      );
      const menu = page.locator('#relief-light-sheet');
      await expect(menu).toBeHidden();
      await trigger.click();
      await expect(menu).toBeVisible();
      await menu
        .getByRole('button', { name: theme === 'dark' ? 'Evening sun' : 'Abendsonne' })
        .click();
      await expect(menu).toBeHidden();
      await page.keyboard.press('Escape');
      await expect.poll(async () => (await reliefStatus(page))?.preset).toBe('evening');
      await (await openLegendSigns(page)).locator('.legend-notes summary').click();
      await expect(page.locator('.relief-note')).toContainText(
        theme === 'dark' ? 'evening sun' : 'Abendsonne',
      );
    });
  }

  test('falls back to the baked shade when the normal tiles fail', async ({ page }) => {
    test.skip(!hasLayers, 'The installed relief has no lighting layers');
    await page.route('**/relief/normal/**', (route) => route.abort());
    await open(page, 'at&view=4426257,2685033,48');
    await reliefIdle(page);
    const status = (await reliefStatus(page))!;
    expect(status).toMatchObject({ mode: 'dynamic', level: 1, failed: 0 });
    expect(status.loaded.dynamic).toBe(0);
    expect(status.loaded.shade).toBe(status.wanted);
    expect(status.shadeFallbacks).toBe(status.wanted);
    expect(status.pieces).toBeGreaterThan(0);
  });

  test('phone overview fetches no relief', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, 'at');
    await expect
      .poll(() => page.evaluate(() => window.__atlas?.relief !== null), { timeout: 15_000 })
      .toBe(true);
    await page.waitForTimeout(500);
    expect((await reliefStatus(page))!).toMatchObject({ level: null, wanted: 0, pieces: 0 });
    expect((await reliefRequests(page)).map(({ path }) => path)).toEqual(['relief/index.json']);
  });

  test('captures the relief views (set ATLAS_RELIEF_SCREEN_DIR)', async ({ page }) => {
    test.skip(!screens, 'Set ATLAS_RELIEF_SCREEN_DIR to capture screenshots');
    test.setTimeout(600_000);
    mkdirSync(screens!, { recursive: true });
    for (const size of [
      { width: 1600, height: 1000 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(size);
      for (const theme of ['dark', 'light'] as const) {
        for (const locale of ['en', 'de'] as const) {
          for (const { name, view } of VIEWS) {
            await page.addInitScript(
              ([locale, theme]) => {
                Object.defineProperty(navigator, 'language', {
                  get: () => locale,
                  configurable: true,
                });
                localStorage.setItem('atlas4x.theme', theme);
              },
              [locale, theme] as const,
            );
            prepared.add(page);
            await page.goto(`/?release=at${view ? `&view=${view}` : ''}`);
            await expect
              .poll(
                () => page.evaluate(() => !!window.__atlas?.ready && window.__atlas.labelIdle),
                {
                  timeout: 20_000,
                },
              )
              .toBe(true);
            await expect
              .poll(
                () =>
                  page.evaluate(() => {
                    const relief = window.__atlas?.relief;
                    return !!relief && relief.idle && !!window.__atlas?.lineIdle;
                  }),
                { timeout: 30_000 },
              )
              .toBe(true);
            await page.waitForTimeout(300);
            const file = `${theme === 'dark' ? 'night' : 'light'}-${size.width}x${size.height}-${locale}-${name}.png`;
            await page.screenshot({ path: join(screens!, file) });
          }
        }
      }
    }
  });
});

test('a shade-only release keeps the Relief toggle and hides the light menu', async ({ page }) => {
  const shadeOnly = 'at-2026.8+rules-0.3.0.r2';
  test.skip(
    !existsSync(new URL(`${shadeOnly}/relief/index.json`, releases)),
    'Requires the installed Austria release with baked shade',
  );
  await open(page, `${encodeURIComponent(shadeOnly)}&view=4426257,2685033,48`);
  await reliefIdle(page);
  await expect((await openLayers(page)).getByRole('checkbox', { name: 'Relief' })).toBeChecked();
  await expect(page.locator('.relief-light-trigger, .relief-light-menu')).toHaveCount(0);
  expect(await reliefStatus(page)).toMatchObject({ mode: 'shade', visible: true });
});

test('a release without the relief extension draws no relief and offers no toggle', async ({
  page,
}) => {
  await open(page, 'mock-0.1');
  await page.waitForTimeout(1500);
  expect(await reliefStatus(page)).toBeNull();
  await expect(
    page.locator('#mobile-layers').getByRole('checkbox', { name: 'Relief', includeHidden: true }),
  ).toHaveCount(0);
  expect(await reliefRequests(page)).toEqual([]);
});

for (const file of ['index.json', '2/*.webp']) {
  test(`relief recovers after an interrupted ${file} request`, async ({ page }) => {
    test.skip(!available, 'Requires the Austria relief extension');
    let interrupted: string | undefined;
    let recovered = false;
    await page.route(`**/relief/${file}`, async (route) => {
      const url = route.request().url();
      if (!interrupted) {
        interrupted = url;
        await route.abort();
      } else {
        if (url === interrupted) recovered = true;
        await route.continue();
      }
    });
    await open(page, 'at');
    await reliefIdle(page);
    expect(await reliefStatus(page)).toMatchObject({ visible: true, failed: 0 });
    expect((await reliefStatus(page))?.pieces).toBeGreaterThan(0);
    expect(recovered).toBe(true);
  });
}

test('disabling visible relief aborts queued tile work and turning it back on resumes', async ({
  page,
}) => {
  test.skip(!available, 'Requires the Austria relief extension');
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    const counts = { started: 0, cancelled: 0 };
    Object.assign(window, { reliefReads: counts });
    window.fetch = (input, init) => {
      if (new URL(String(input), location.href).pathname.match(/\/relief\/.*\.webp$/)) {
        counts.started++;
        init?.signal?.addEventListener('abort', () => counts.cancelled++, { once: true });
      }
      return original(input, init);
    };
  });
  const counts = () =>
    page.evaluate(
      () =>
        (window as unknown as { reliefReads: { started: number; cancelled: number } }).reliefReads,
    );
  let unblock!: () => void;
  const held = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  await page.route('**/relief/**/*.webp', async (route) => {
    await held;
    await route.continue().catch(() => {}); // The client can cancel a held request.
  });
  await open(page, 'at&benchmark&view=4525730,2665993,110');
  await expect.poll(async () => (await counts()).started).toBeGreaterThan(0);
  const toggle = (await openLayers(page)).getByRole('checkbox', { name: 'Relief' });
  try {
    await toggle.uncheck();
    await expect.poll(async () => (await counts()).cancelled).toBeGreaterThan(0);
    await expect
      .poll(reliefStatus.bind(null, page))
      .toMatchObject({ visible: false, loading: 0, wanted: 0 });
    const { started } = await counts();
    await page.evaluate(async () => {
      window.__atlas!.setBenchmarkView!({ x: 4595746, y: 2723041, zoom: 60 });
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
    expect((await counts()).started).toBe(started);
  } finally {
    unblock();
  }
  const { started } = await counts();
  await toggle.check();
  await page.keyboard.press('Escape');
  await reliefIdle(page);
  expect((await counts()).started).toBeGreaterThan(started);
  expect((await reliefStatus(page))?.pieces).toBeGreaterThan(0);
});
