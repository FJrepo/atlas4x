import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import { center } from '../src/app/core/grid/grid';
import type { ArtManifest } from '../src/app/map/terrain-art-atlas';
import { preserveMapPixels } from './canvas-pixels';

const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const at = existsSync(aliases)
  ? (JSON.parse(readFileSync(aliases, 'utf8')) as Record<string, string>)['at']
  : undefined;
const hasAustria = !!at && existsSync(new URL(`${at}/manifest.json`, releases));
const screenshotDir = process.env['ATLAS_TERRAIN_ART_SCREEN_DIR'];

async function ready(page: Page, query: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/?${query}`);
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
}

async function settled(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const atlas = window.__atlas;
          return !!atlas && atlas.renderedFrames > 0 && atlas.lineIdle && atlas.labelIdle;
        }),
      { timeout: 30_000 },
    )
    .toBe(true);
}

const MOCK_VIEW = 'release=mock-0.1&lens=terrain&view=4311000,2677000';

const artStatus = (page: Page) => page.evaluate(() => window.__atlas?.terrainArt ?? null);

test('close city and industrial labels use their art tile on phones', async ({ page }) => {
  test.skip(!hasAustria, 'Requires the published Austria release');
  await page.setViewportSize({ width: 390, height: 844 });
  const tiles = JSON.parse(readFileSync(new URL(`${at}/tiles/index.json`, releases), 'utf8')) as {
    q: number[];
    r: number[];
  };
  await ready(page, 'release=at&lens=terrain&benchmark');
  for (const [name, q, r] of [
    ['Innsbruck', 576, 620],
    ['Lenzing', 598, 640],
    ['Wien', 634, 649],
  ] as const) {
    const [x, y] = center(q, r);
    await page.evaluate((view) => window.__atlas!.setBenchmarkView!(view), { x, y, zoom: 160 });
    await expect
      .poll(async () => (await artStatus(page))?.settlementSlots, { timeout: 30_000 })
      .toBeDefined();
    await settled(page);
    const target = await page.evaluate(
      (name) => window.__atlas!.visiblePlaceTargets.find((p) => p.name === name),
      name,
    );
    expect(target, name).toBeDefined();
    expect([tiles.q[target!.tile], tiles.r[target!.tile]], name).toEqual([q, r]);
  }
});

test('Austrian city cores and industrial hotspots render their own settlement art', async ({
  page,
}) => {
  test.skip(!hasAustria, 'Requires the published Austria release');
  test.setTimeout(95_000);
  const atlas = JSON.parse(
    readFileSync(new URL('../src/assets/terrain-art/terrain-art.json', import.meta.url), 'utf8'),
  ) as ArtManifest;
  const tier = '256';
  const markedCells = Object.entries(atlas.cells).flatMap(([key, { tiers }]) => {
    if (/^(settlement-[23]-|gruenderzeit-)/.test(key))
      return [{ rect: tiers[tier], color: '#ff00ff' }];
    if (/^(steel|refinery|pulp|logistics|factory)-/.test(key))
      return [{ rect: tiers[tier], color: '#00ffff' }];
    return [];
  });
  // Color the UVs so the canvas check distinguishes the art actually drawn on each tile.
  const pages = atlas.groups.settlements[tier].pages;
  const images = await page.evaluate(
    ({ pages, markedCells }) =>
      pages.map(({ width, height }, pageIndex) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d')!;
        for (const {
          rect: [index, x, y, w, h],
          color,
        } of markedCells) {
          ctx.fillStyle = color;
          if (index === pageIndex) ctx.fillRect(x, y, w, h);
        }
        return canvas.toDataURL().split(',')[1];
      }),
    { pages, markedCells },
  );
  const pageImages = new Map(
    pages.map(({ image }, i) => [image, Buffer.from(images[i], 'base64')]),
  );
  await page.route('**/assets/terrain-art/terrain-settlements-256*.png', (route) =>
    route.fulfill({
      contentType: 'image/png',
      body: pageImages.get(new URL(route.request().url()).pathname.split('/').at(-1)!),
    }),
  );
  await preserveMapPixels(page);
  await ready(page, `release=at&lens=terrain&benchmark&view=${center(634, 649).join(',')},220`);
  await expect
    .poll(async () => (await artStatus(page))?.settlementSlots, { timeout: 30_000 })
    .toBeDefined();
  await expect.poll(async () => (await artStatus(page))?.tiers.settlements).toBe(256);

  for (const [name, q, r, art] of [
    ['Wien Innere Stadt', 634, 649, 'city'],
    ['Salzburg Altstadt', 593, 634, 'city'],
    ['Salzburg banner', 592, 635, 'city'],
    ['Graz', 638, 618, 'city'],
    ['Linz', 604, 648, 'city'],
    ['Innsbruck', 575, 620, 'city'],
    ['Klagenfurt', 627, 606, 'city'],
    ['Steyr core', 609, 642, 'city'],
    ['Wels core', 602, 645, 'city'],
    ['Linz voestalpine', 605, 648, 'industry'],
    ['Leoben-Donawitz', 628, 626, 'industry'],
    ['Schwechat west', 637, 647, 'industry'],
    ['Schwechat east', 638, 647, 'industry'],
    ['Lenzing', 598, 640, 'industry'],
    ['Steyr-Münichholz', 610, 642, 'industry'],
    ['Thalheim bei Wels', 602, 644, 'industry'],
  ] as const) {
    const [x, y] = center(q, r);
    const previousFrame =
      name === 'Wien Innere Stadt'
        ? 0
        : await page.evaluate(
            (view) => {
              const map = window.__atlas!;
              const frame = map.renderedFrames;
              map.setBenchmarkView!(view);
              return frame;
            },
            { x, y, zoom: 220 },
          );
    await expect
      .poll(
        () =>
          page.locator('.map-canvas canvas').evaluate(
            (source: HTMLCanvasElement, { frame, art }) => {
              if (window.__atlas!.renderedFrames <= frame) return 0;
              const copy = document.createElement('canvas');
              copy.width = 64;
              copy.height = 48;
              const ctx = copy.getContext('2d')!;
              ctx.drawImage(source, 32 - source.width / 2, 8 - source.height / 2);
              const rgba = ctx.getImageData(0, 0, 64, 48).data;
              let marked = 0;
              for (let i = 0; i < rgba.length; i += 4) {
                const city = rgba[i] > 240 && rgba[i + 1] < 16;
                const industry = rgba[i] < 16 && rgba[i + 1] > 240;
                if (rgba[i + 2] > 240 && (art === 'city' ? city : industry)) marked++;
              }
              return marked;
            },
            { frame: previousFrame, art },
          ),
        { message: `${name} (${q}_${r}) draws ${art} art`, timeout: 10_000 },
      )
      .toBeGreaterThan(500);
  }
});

for (const scheme of ['dark', 'light'] as const) {
  test(`small settlement backplates read over baked terrain in the ${scheme} atlas`, async ({
    page,
  }) => {
    test.skip(!hasAustria, 'Requires the published Austria release');
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.addInitScript((theme) => localStorage.setItem('atlas4x.theme', theme), scheme);
    await preserveMapPixels(page);
    for (const [view, name] of [
      ['4734080,2677070,240', 'Raaba-Grambach'],
      ['4687677,2864440,200', 'Gmünd'],
    ]) {
      await ready(page, `release=at&lens=terrain&view=${view}`);
      await settled(page);
      await expect.poll(async () => (await artStatus(page))?.source).toBe('baked');
      await expect
        .poll(() => page.evaluate((name) => window.__atlas!.visibleLabels.includes(name), name))
        .toBe(true);
      expect(
        await page.evaluate((name) => window.__atlas!.visibleBanners.includes(name), name),
      ).toBe(false);
      const pixel = await page
        .locator('.map-canvas canvas')
        .evaluate((canvas: HTMLCanvasElement, name) => {
          const { left, top } = window.__atlas!.visiblePlaceTargets.find(
            (label) => label.name === name,
          )!.text;
          const ratio = canvas.width / canvas.clientWidth;
          const sample = document.createElement('canvas');
          sample.width = sample.height = 1;
          const context = sample.getContext('2d')!;
          // At the left of the name, inside the plate but above the letter strokes.
          context.drawImage(
            canvas,
            Math.round((left + 4) * ratio),
            Math.round((top + 3) * ratio),
            1,
            1,
            0,
            0,
            1,
            1,
          );
          return [...context.getImageData(0, 0, 1, 1).data];
        }, name);
      const halo = scheme === 'dark' ? [11, 20, 36] : [255, 254, 249];
      expect(pixel[3]).toBe(255);
      expect(Math.max(...halo.map((channel, i) => Math.abs(channel - pixel[i])))).toBeLessThan(48);
    }
  });
}

test.describe('baked terrain art', () => {
  test('replaces the procedural placeholder between two frames', async ({ page }) => {
    // Hold the atlases back so the placeholder shows first.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/assets/terrain-art/*.png', async (route) => {
      await held;
      await route.continue();
    });
    await ready(page, `${MOCK_VIEW},60`);
    await expect.poll(() => page.evaluate(() => window.__atlas?.terrainArtVisible)).toBe(true);
    await expect.poll(async () => (await artStatus(page))?.source).toBe('procedural');
    release();
    await expect
      .poll(async () => (await artStatus(page))?.source, { timeout: 20_000 })
      .toBe('baked');
    const status = (await artStatus(page))!;
    expect(status.failed).toBe(false);
    expect(status.blankFrames).toBe(0);
    expect(status.swaps).toBeGreaterThanOrEqual(4);
    // 60 px hexes on a 1x screen use the smallest tier everywhere.
    expect(Object.values(status.tiers)).toEqual([128, 128, 128, 128]);
    expect(status.textureBytes).toBeGreaterThan(0);
    expect(status.textureBytes).toBeLessThan(24 * 1024 * 1024);
    expect(await page.evaluate(() => window.__atlas?.terrainArtVisible)).toBe(true);
  });

  test('loads the atlases only for the Terrain lens, larger tiers close up', async ({ page }) => {
    const atlases: string[] = [];
    page.on('request', (request) => {
      const name = new URL(request.url()).pathname.match(/terrain-art\/(.+)$/)?.[1];
      if (name) atlases.push(name);
    });
    await ready(page, `${MOCK_VIEW.replace('lens=terrain', 'lens=population')},60`);
    await settled(page);
    expect(await page.evaluate(() => window.__atlas?.terrainArtVisible)).toBe(false);
    expect(atlases).toEqual([]);
    await page.getByRole('button', { name: 'Terrain', exact: true }).click();
    await expect
      .poll(async () => (await artStatus(page))?.source, { timeout: 20_000 })
      .toBe('baked');
    expect(atlases).toContain('terrain-art.json');
    expect(atlases).toContain('terrain-settlements-128.png');
    expect(atlases.some((name) => name.includes('-256'))).toBe(false);

    await ready(page, `${MOCK_VIEW},200`);
    await expect
      .poll(async () => (await artStatus(page))?.source, { timeout: 20_000 })
      .toBe('baked');
    const status = (await artStatus(page))!;
    expect(status.tiers).toEqual({ ground: 256, relief: 256, trees: 256, settlements: 256 });
    expect(status.blankFrames).toBe(0);
    expect(atlases).toContain('terrain-settlements-256.png');
  });

  test('uses the 512 px settlements on a 2x screen at the largest zoom, within the budget', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 800, height: 600 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    await ready(page, `${MOCK_VIEW},240`);
    await expect
      .poll(async () => (await artStatus(page))?.source, { timeout: 20_000 })
      .toBe('baked');
    await expect
      .poll(async () => (await artStatus(page))?.tiers.settlements, { timeout: 20_000 })
      .toBe(512);
    const status = (await artStatus(page))!;
    expect(status.tiers.ground).toBe(128);
    expect(status.textureBytes).toBeLessThanOrEqual(24 * 1024 * 1024);
    await context.close();
  });

  test('keeps the procedural art when the atlases are unavailable', async ({ page }) => {
    await page.route('**/assets/terrain-art/**', (route) => route.fulfill({ status: 404 }));
    await ready(page, `${MOCK_VIEW},60`);
    await expect.poll(async () => (await artStatus(page))?.failed).toBe(true);
    const status = (await artStatus(page))!;
    expect(status.source).toBe('procedural');
    expect(status.tiers).toEqual({ ground: null, relief: null, trees: null, settlements: null });
    expect(await page.evaluate(() => window.__atlas?.terrainArtVisible)).toBe(true);
  });
});

test('changes tiers at DPR 2 with stable Austrian winners and no blank art frames', async ({
  browser,
}) => {
  test.skip(!hasAustria, 'Requires the published Austria release');
  test.setTimeout(95_000);
  const context = await browser.newContext({
    viewport: { width: 1000, height: 720 },
    deviceScaleFactor: 2,
  });
  try {
    const page = await context.newPage();
    const canonicalReads: string[] = [];
    page.on('request', (request) => {
      const filename = new URL(request.url()).pathname.match(
        /\/lines\/(roads-major|rail|rivers)\.json$/,
      )?.[1];
      if (filename) canonicalReads.push(filename);
    });
    await page.addInitScript(() => {
      let peak = 0;
      const sample = () => {
        peak = Math.max(peak, window.__atlas?.terrainArt?.textureBytes ?? 0);
        requestAnimationFrame(sample);
      };
      Object.defineProperty(window, 'terrainResidencyPeak', { get: () => peak });
      localStorage.setItem('atlas4x.theme', 'light');
      requestAnimationFrame(sample);
    });
    await ready(page, 'release=at&benchmark&lens=terrain&view=4645000,2805922,58');
    await expect
      .poll(async () => (await artStatus(page))?.settlementSlots, { timeout: 30_000 })
      .toBeDefined();
    const slots = (await artStatus(page))!.settlementSlots!;
    const knownEdition = /^at-2026\.16\+rules-0\.4\.[01](?:\.r\d+)?$/.test(at ?? '');
    if (knownEdition) {
      const totals = (prefix: string) =>
        Object.entries(slots)
          .filter(([id]) => id.startsWith(prefix))
          .reduce((sum, [, count]) => sum + count, 0);
      expect(['logistics', 'factory', 'pulp', 'refinery', 'steel'].map(totals)).toEqual([
        19, 10, 8, 3, 2,
      ]);
      expect(slots['housing-estate-1']).toBe(8);
      expect(totals('settlement-1-')).toBe(5);
      expect(Object.values(slots).reduce((sum, count) => sum + count, 0)).toBe(97 + 42 + 8 + 5);
    }
    for (const [index, [tier, zoom]] of [
      [128, 58],
      [256, 112],
      [512, 220],
      [128, 56],
      [512, 220],
      [256, 112],
      [128, 56],
    ].entries()) {
      if (index === 3) {
        await page.getByRole('button', { name: 'Night atlas', exact: true }).click();
        await expect.poll(() => page.evaluate(() => window.__atlas?.theme)).toBe('dark');
      }
      if (index === 5) {
        await page.getByRole('button', { name: 'Light map', exact: true }).click();
        await expect.poll(() => page.evaluate(() => window.__atlas?.theme)).toBe('light');
      }
      await page.evaluate(
        (zoom) => window.__atlas!.setBenchmarkView!({ x: 4645000, y: 2805922, zoom }),
        zoom,
      );
      const expected =
        tier === 512
          ? { ground: 128, relief: 128, trees: 256, settlements: 512 }
          : { ground: tier, relief: tier, trees: tier, settlements: tier };
      await expect
        .poll(async () => (await artStatus(page))?.tiers, { timeout: 15_000 })
        .toEqual(expected);
      const status = (await artStatus(page))!;
      expect(status.source).toBe('baked');
      expect(status.failed).toBe(false);
      expect(status.blankFrames).toBe(0);
      expect(status.settlementSlots).toEqual(slots);
    }
    if (knownEdition) {
      expect(canonicalReads.sort()).toEqual(['rail', 'rivers', 'roads-major']);
    }
    const peak = await page.evaluate(() => Reflect.get(window, 'terrainResidencyPeak') as number);
    expect(peak).toBeLessThanOrEqual(24 * 1024 * 1024);
    console.log('DPR 2 terrain peak', peak, 'bytes');
  } finally {
    await context.close();
  }
});

/** Views of the screenshot loop: EPSG:3035 centre and hex width (CSS px). */
const VIEWS: [name: string, x: number, y: number, zoom: number, mobileZoom: number][] = [
  ['tyrol', 4425000, 2686000, 48, 48],
  ['hallstatt-max', 4595682, 2723283, 240, 240],
  ['graz-max', 4734080, 2677070, 240, 240],
  ['innsbruck-max', 4426522, 2684227, 240, 240],
  ['innsbruck-close', 4426522, 2684227, 120, 110],
  ['marchfeld', 4818017, 2815515, 120, 110],
  ['waldviertel', 4704157, 2847585, 120, 110],
  ['hohe-tauern', 4526084, 2668896, 120, 110],
];

test.describe('terrain art screenshots', () => {
  test.skip(
    !hasAustria || !screenshotDir,
    'Set ATLAS_TERRAIN_ART_SCREEN_DIR with the Austria release installed',
  );
  for (const scheme of ['dark', 'light'] as const) {
    for (const [width, height, scale] of [
      [1600, 1000, 1],
      [390, 844, 1],
      [1600, 1000, 2],
    ] as const) {
      test(`${scheme} · ${width}×${height} @${scale}x`, async ({ browser }) => {
        test.setTimeout(400_000);
        mkdirSync(screenshotDir!, { recursive: true });
        const context = await browser.newContext({
          viewport: { width, height },
          deviceScaleFactor: scale,
          colorScheme: scheme,
        });
        const page = await context.newPage();
        await page.addInitScript((theme) => localStorage.setItem('atlas4x.theme', theme), scheme);
        const mobile = width < 640;
        const views = scale === 2 ? VIEWS.filter(([name]) => name.endsWith('-max')) : VIEWS;
        const save = async (view: string) => {
          await settled(page);
          // Wait for the baked atlases where the art shows (the procedural placeholder before them).
          await expect
            .poll(() =>
              page.evaluate(() => {
                const atlas = window.__atlas;
                return !atlas?.terrainArtVisible || atlas.terrainArt?.source !== 'procedural';
              }),
            )
            .toBe(true);
          await page.waitForTimeout(1500);
          await page.screenshot({
            path: join(screenshotDir!, `${scheme}-${width}x${height}@${scale}x-${view}.png`),
            animations: 'disabled',
          });
        };
        if (scale === 1) {
          await ready(page, 'release=at&lens=terrain');
          await save('overview');
        }
        for (const [name, x, y, zoom, mobileZoom] of views) {
          await ready(page, `release=at&lens=terrain&view=${x},${y},${mobile ? mobileZoom : zoom}`);
          await save(name);
        }
        await context.close();
      });
    }
  }
});

for (const file of ['terrain-art.json', 'terrain-ground-*.png']) {
  test(`baked terrain recovers from an interrupted ${file} download`, async ({ page }) => {
    let interrupted: string | undefined;
    let recovered = false;
    await page.route(`**/assets/terrain-art/${file}`, async (route) => {
      const url = route.request().url();
      if (!interrupted) {
        interrupted = url;
        await route.abort();
      } else {
        if (url === interrupted) recovered = true;
        await route.continue();
      }
    });
    await ready(page, `${MOCK_VIEW},60`);
    await expect
      .poll(async () => (await artStatus(page))?.source, { timeout: 20_000 })
      .toBe('baked');
    expect(recovered).toBe(true);
  });
}

test('Salzburg stays by its domestic dot along the western border', async ({ page }) => {
  test.skip(!hasAustria, 'Requires the published Austria release');
  const [x, y] = center(593, 634);
  await ready(page, `release=at&benchmark&lens=terrain&view=${x},${y},84`);
  await settled(page);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const place = window.__atlas!.visiblePlaceTargets.find((p) => p.name === 'Salzburg');
        if (!place) return Infinity;
        const boxes = [place.text, ...(place.chips ?? [])];
        const midX =
          (Math.min(...boxes.map((b) => b.left)) + Math.max(...boxes.map((b) => b.right))) / 2;
        const midY =
          (Math.min(...boxes.map((b) => b.top)) + Math.max(...boxes.map((b) => b.bottom))) / 2;
        return Math.hypot(midX - place.dot.x, midY - place.dot.y);
      }),
    )
    .toBeLessThanOrEqual(48);
});
