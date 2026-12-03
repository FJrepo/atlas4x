import { openLayers } from './legend';
import { existsSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import { center, ROW_SPACING, tileKey, WIDTH, type Point } from '../src/app/core/grid/grid';
import type { AdminUnit, Manifest } from '../src/app/core/release/release';
import { preserveMapPixels } from './canvas-pixels';

const root = new URL('../../data/releases/', import.meta.url);
const aliasesFile = new URL('aliases.json', root);
const aliases: Record<string, string> = existsSync(aliasesFile)
  ? JSON.parse(readFileSync(aliasesFile, 'utf8'))
  : {};
const file = <T>(id: string, path: string): T =>
  JSON.parse(readFileSync(new URL(`${id}/${path}`, root), 'utf8'));
const manifestFor = (alias: string): Manifest | undefined => {
  const id = aliases[alias];
  if (!id || !existsSync(new URL(`${id}/manifest.json`, root))) return undefined;
  const manifest = file<Manifest>(id, 'manifest.json');
  return manifest.extensions?.mapView ? manifest : undefined;
};

async function openAt(page: Page, release: string, point: Point, zoom: number): Promise<void> {
  await page.goto(`/?release=${release}&benchmark&view=${[...point, zoom].join(',')}`);
  await expect
    .poll(() => page.evaluate(() => window.__atlas?.renderedFrames ?? 0))
    .toBeGreaterThan(0);
}

async function setView(page: Page, point: Point, zoom: number): Promise<void> {
  await page.evaluate(
    async ({ x, y, zoom }) => {
      window.__atlas!.setBenchmarkView!({ x, y, zoom });
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    },
    { x: point[0], y: point[1], zoom },
  );
}

async function settled(page: Page, level: string, timeout?: number) {
  await expect
    .poll(
      () =>
        page.evaluate(() => ({
          level: window.__atlas?.lineChunks?.level,
          idle: window.__atlas?.lineIdle,
          missing: window.__atlas?.lineChunks?.missing,
        })),
      { timeout },
    )
    .toEqual({ level, idle: true, missing: [] });
}

async function recordFragmentReads(page: Page) {
  await page.addInitScript(() => {
    const benchmark = window as Window & { fragmentReadsAfterFrame: boolean[] };
    benchmark.fragmentReadsAfterFrame = [];
    const fetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (new URL(url, location.href).pathname.endsWith('/tiles/fragments.json')) {
        const map = window.__atlas;
        benchmark.fragmentReadsAfterFrame.push(!!map?.ready && map.renderedFrames > 0);
      }
      return fetch(input, init);
    };
  });
  return () =>
    page.evaluate(
      () => (window as Window & { fragmentReadsAfterFrame: boolean[] }).fragmentReadsAfterFrame,
    );
}

async function riverPixels(page: Page, points: Point[]) {
  return page.locator('.map-canvas canvas').evaluate(
    (source: HTMLCanvasElement, { points, width }) => {
      const copy = document.createElement('canvas');
      copy.width = source.width;
      copy.height = source.height;
      const context = copy.getContext('2d')!;
      context.drawImage(source, 0, 0);
      const view = window.__atlas!.view!;
      const scale = ((source.width / source.clientWidth) * view.zoom) / width;
      return points.map(([x, y]) => {
        const px = Math.floor(source.width / 2 + (x - view.x) * scale);
        const py = Math.floor(source.height / 2 - (y - view.y) * scale);
        return [...context.getImageData(px, py, 1, 1).data];
      });
    },
    { points, width: WIDTH },
  );
}

const seamCases = [
  {
    alias: 'fixture',
    cut: [4318750, 2690725.074168798],
    before: [4319241.1, 2689967.7],
    keys: ['26_19', '27_19'],
    hashes: [
      'sha256:0bca21527cf06013d5aa804ebaf486542dbac98c99c45326cd991529cfa851e2',
      'sha256:0d41134d6c31be500dc0075fda646e673c5ad684472bc3cf48efbe3b33c45237',
    ],
  },
  {
    alias: 'at',
    cut: [4638750, 2724690.0802154876],
    before: [4637660.4, 2724773.5],
    keys: ['28_19', '29_19'],
    hashes: [
      'sha256:d4a8af6066196e8a9e49eb619350c2b961555813d74b62f75645d56fe3e39839',
      'sha256:11cc0a8fde3e6a42daa82e5a2a1c8330fd4aea5851a3ce609d7f2e0aa283188d',
    ],
  },
] as const;

for (const { alias, cut, before, keys, hashes } of seamCases) {
  test(
    `${alias} close link and pan render both river pieces without a seam`,
    { tag: '@swiftshader' },
    async ({ page }) => {
      const manifest = manifestFor(alias);
      test.skip(
        !keys.every(
          (key, i) => manifest?.files[`view/lines/detail/rivers/${key}.json`] === hashes[i],
        ),
        `Requires the published ${alias} river seam with the calibrated coordinates`,
      );
      const requested: string[] = [];
      page.on('request', (request) =>
        requested.push(decodeURIComponent(new URL(request.url()).pathname)),
      );
      // Isolate the line renderer from the separate, once-per-release industry survey.
      await page.route('**/tiles/built.nres.area.json', (route) => route.fulfill({ status: 404 }));
      const fragmentReads = await recordFragmentReads(page);
      await preserveMapPixels(page);
      await openAt(page, alias, cut, 240);
      await settled(page, 'detail');
      const distance = Math.hypot(before[0] - cut[0], before[1] - cut[1]);
      const samples: Point[] = Array.from({ length: 21 }, (_, i) => {
        const fraction = ((i - 10) * 18) / distance;
        return [cut[0] + fraction * (before[0] - cut[0]), cut[1] + fraction * (before[1] - cut[1])];
      });
      for (const offset of [0, -5000, 5000, 0]) {
        await setView(page, [cut[0] + offset, cut[1]], 240);
        await settled(page, 'detail');
        expect(await riverPixels(page, samples)).toEqual(samples.map(() => [73, 139, 162, 255]));
      }
      await setView(page, cut, 61);
      await settled(page, 'detail');
      await setView(page, cut, 55);
      await settled(page, 'regional');
      expect(requested.some((path) => path.includes('/view/lines/regional/'))).toBe(true);
      for (const key of keys) {
        expect(
          requested.some((path) => path.endsWith(`/view/lines/detail/rivers/${key}.json`)),
        ).toBe(true);
      }
      expect(
        requested.filter((path) => /^\/releases\/[^/]+\/(lines|lines-lod\/regional)\//.test(path)),
      ).toEqual([]);
      expect(await fragmentReads()).toEqual([true]);
    },
  );
}

test('the Austria 4K view restores full line detail as its geometry window shrinks', async ({
  page,
}) => {
  test.skip(!manifestFor('at'), 'Requires an Austria edition with map view sidecars');
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 3840, height: 2160 });
  const point: Point = [4650000, 2750000];
  await openAt(page, 'at', point, 65);
  await settled(page, 'detail', 20_000);
  const chunks = await page.evaluate(() => window.__atlas!.lineChunks!);
  expect(chunks.resident).toBeLessThanOrEqual(chunks.limit);
  for (const layer of [
    'borders-country',
    'borders-municipality',
    'rivers',
    'roads-major',
    'rail',
  ]) {
    expect(
      chunks.visible.some((path) => path.endsWith(`/${layer}.json`) || path.includes(`/${layer}/`)),
    ).toBe(true);
  }
  expect(chunks.visible.some((path) => path.includes('/detail/'))).toBe(true);
  const municipalities = (paths: string[]) =>
    paths.filter((path) => path.includes('/borders-municipality/'));
  expect(municipalities(chunks.visible)).toHaveLength(4);
  expect(municipalities(chunks.visible).every((path) => path.includes('/regional/'))).toBe(true);

  await setView(page, point, 128);
  await settled(page, 'detail', 20_000);
  const warm = await page.evaluate(() => window.__atlas!.lineChunks!);
  await openAt(page, 'at', point, 128);
  await settled(page, 'detail', 20_000);
  const cold = await page.evaluate(() => window.__atlas!.lineChunks!);
  expect(municipalities(cold.visible)).toHaveLength(4);
  expect(cold.visible.every((path) => path.includes('/detail/'))).toBe(true);
  expect(warm.visible).toEqual(cold.visible);
  expect(warm.resident).toBeLessThanOrEqual(warm.limit);
});

const villach: Point = [4612500, 2619726];
const klagenfurt: Point = [4650000, 2624057];
const carinthiaSeam: Point = [4638750, 2700000];

for (const deviceScaleFactor of [1, 2]) {
  test.describe(`Carinthia line working set at DPR ${deviceScaleFactor}`, () => {
    test.use({ deviceScaleFactor, viewport: { width: 2560, height: 1440 } });

    for (const lens of ['yields', 'population']) {
      test(`${lens} can pan and zoom across the regional threshold without a data error`, async ({
        page,
      }) => {
        test.skip(!manifestFor('at'), 'Requires an Austria edition with map view sidecars');
        test.setTimeout(60_000);
        const alerts: string[] = [];
        await page.exposeFunction('recordMapAlert', (message: string) => alerts.push(message));
        await page.addInitScript(() => {
          const record = () => {
            const alert = document.querySelector('.lens-feedback[role="alert"]');
            if (alert?.textContent)
              void (
                window as Window & { recordMapAlert: (message: string) => void }
              ).recordMapAlert(alert.textContent);
          };
          new MutationObserver(record).observe(document, {
            childList: true,
            subtree: true,
            characterData: true,
          });
        });
        await page.goto(`/?release=at&benchmark&lang=de&lens=${lens}&view=${[...villach, 22]}`);
        await settled(page, 'overview', 15_000);
        await setView(page, villach, 24.1);
        await settled(page, 'regional', 15_000);
        for (const [point, zoom] of [
          [villach, 36.5],
          [[4631250, 2621892], 39],
          [klagenfurt, 42],
          [carinthiaSeam, 42],
        ] as const) {
          await setView(page, point, zoom);
          await settled(page, 'regional', 15_000);
          const { visible, resident, limit } = await page.evaluate(
            () => window.__atlas!.lineChunks!,
          );
          for (const layer of ['borders-country', 'rivers', 'roads-major'])
            expect(
              visible.some(
                (path) => path.includes(`/${layer}/`) || path.endsWith(`/${layer}.json`),
              ),
            ).toBe(true);
          expect(resident).toBeLessThanOrEqual(limit);
        }
        await setView(page, villach, 21);
        await settled(page, 'overview', 15_000);
        expect(alerts).toEqual([]);
      });
    }
  });
}

test('an invalid line file reports only while its chunk belongs to the view', async ({ page }) => {
  const path = 'view/lines/regional/borders-municipality/29_20.json';
  const chunkCorner: Point = [4638750, 2770000];
  const manifest = manifestFor('at');
  test.skip(!manifest?.files[path], 'Requires the published Carinthia municipal chunk');
  await page.route(`**/${path}`, (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: ' '.repeat(manifest!.sizes![path] - 2) + '{}',
    }),
  );
  await openAt(page, 'at', chunkCorner, 42);
  const alert = page.locator('.lens-feedback[role="alert"]');
  await expect(alert).toContainText(`Invalid edition data · ${path}`, { timeout: 15_000 });
  await setView(page, chunkCorner, 20);
  await settled(page, 'overview');
  await expect(alert).toHaveCount(0);
  await setView(page, chunkCorner, 42);
  await expect(alert).toContainText(path);
});

test(
  'a failed detail river chunk lets its sibling draw and retries in place',
  { tag: '@swiftshader' },
  async ({ page }) => {
    const { cut, before, keys, hashes } = seamCases[1];
    const manifest = manifestFor('at');
    const paths = keys.map((key) => `view/lines/detail/rivers/${key}.json`);
    test.skip(
      !paths.every((path, i) => manifest?.files[path] === hashes[i]),
      'Requires the published Austria river seam with the calibrated coordinates',
    );

    let attempts = 0;
    let releaseRetry!: () => void;
    const holdRetry = new Promise<void>((resolve) => {
      releaseRetry = resolve;
    });
    await page.route(`**/${paths[1]}`, async (route) => {
      if (++attempts === 1) {
        await route.fulfill({ status: 503 });
        return;
      }
      await holdRetry;
      await route.continue();
    });

    const after: Point = [2 * cut[0] - before[0], 2 * cut[1] - before[1]];
    const river = [73, 139, 162, 255];
    try {
      await preserveMapPixels(page);
      await openAt(page, 'at', cut, 55);
      await settled(page, 'regional');
      await setView(page, cut, 240);
      await expect
        .poll(() =>
          page.evaluate(() =>
            window.__atlas!.lineChunks!.missing.filter((path) => path.includes('/rivers/')),
          ),
        )
        .toEqual([paths[1]]);
      await expect.poll(async () => (await riverPixels(page, [cut, before]))[1]).toEqual(river);
      await expect.poll(() => attempts).toBe(2);
      expect(await page.evaluate(() => window.__atlas!.lineIdle)).toBe(false);
    } finally {
      releaseRetry();
    }
    await settled(page, 'detail');
    expect(await riverPixels(page, [cut, before, after])).toEqual([river, river, river]);
    expect(attempts).toBe(2);
  },
);

test('a jump to another chunk aborts the stalled request and fills the destination', async ({
  page,
}) => {
  test.skip(!manifestFor('at'), 'Requires an Austria edition with map view sidecars');
  let releaseRequest!: () => void;
  const heldRequest = new Promise<void>((resolve) => {
    releaseRequest = resolve;
  });
  const firstChunk = '**/view/lines/detail/borders-municipality/26_19.json';
  await page.route(firstChunk, async (route) => {
    try {
      await heldRequest;
      await route.continue();
    } catch {
      // The fetch is already gone after viewport cancellation.
    }
  });
  const started = page.waitForRequest(firstChunk);
  const failed = page.waitForEvent('requestfailed', (request) =>
    request.url().endsWith('/view/lines/detail/borders-municipality/26_19.json'),
  );
  try {
    await openAt(page, 'at', [4295000, 2690000], 240);
    await started;
    await setView(page, [4690000, 2760000], 240);
    expect((await failed).failure()?.errorText).toMatch(/ABORTED/);
    await settled(page, 'detail');
    const chunks = await page.evaluate(() => window.__atlas!.lineChunks!);
    expect(chunks.cancelled).toBeGreaterThan(0);
    expect(chunks.visible.every((path) => !path.endsWith('/26_19.json'))).toBe(true);
  } finally {
    releaseRequest();
  }
});

test('a cold DACH link at the densest four-chunk corner fills the view within budget', async ({
  page,
}) => {
  const release = 'dach-synthetic-2026.1+rules-0.3.0.r2';
  test.skip(
    !existsSync(new URL(`${release}/manifest.json`, root)),
    'Requires the D8 synthetic proxy',
  );
  const corner: Point = [(32 * 27 - 0.25) * WIDTH, (32 * 21 - 0.5) * ROW_SPACING];
  await openAt(page, encodeURIComponent(release), corner, 240);
  await settled(page, 'detail');
  const { chunks, buffers } = await page.evaluate(() => ({
    chunks: window.__atlas!.lineChunks!,
    buffers: window.__atlas!.bufferBytes!,
  }));
  expect(chunks.visible.filter((path) => path.includes('/rivers/'))).toHaveLength(4);
  expect(chunks.resident).toBeLessThanOrEqual(chunks.limit);
  expect(buffers.gpuBuffers).toBeLessThanOrEqual(32 * 1024 * 1024);
  expect(buffers.typedArrays).toBeLessThanOrEqual(32 * 1024 * 1024);
  await setView(page, corner, 32);
  await settled(page, 'regional');
});

test('fragment and sidecar paths agree on map labels, hover, search and City View', async ({
  page,
}) => {
  const manifest = manifestFor('at');
  test.skip(!manifest, 'Requires an Austria edition with map view sidecars');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const id = manifest!.releaseId;
  const { q, r } = file<{ q: number[]; r: number[] }>(id, 'tiles/index.json');
  const { id: unitId, tile } = file<AdminUnit[]>(id, 'admin/units.json').find(
    (unit) => unit.name === 'Graz' && unit.level === 'municipality',
  )!;
  const point = center(q[tile!], r[tile!]);
  let requested: string[] = [];
  page.on('request', (request) =>
    requested.push(decodeURIComponent(new URL(request.url()).pathname)),
  );
  const fragmentReads = await recordFragmentReads(page);
  const capture = async (sidecar: boolean) => {
    await openAt(page, 'at', point, 48);
    expect(requested.some((path) => path.endsWith('/view/places.json'))).toBe(sidecar);
    await expect.poll(fragmentReads).toEqual([sidecar]);
    const box = (await page.locator('.map-canvas').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const tooltip = page.locator('.map-tooltip');
    await expect(tooltip).toContainText(tileKey(q[tile!], r[tile!]));
    const hover = await tooltip.innerText();
    // Landmarks can promote a nearby label or displace it once the close-zoom atlas arrives.
    await expect
      .poll(() =>
        page.evaluate(
          () => !!window.__atlas?.labelIdle && window.__atlas.landmarkAtlases.includes(160),
        ),
      )
      .toBe(true);
    const labels = await page.evaluate(() => window.__atlas!.visibleLabels);
    expect(labels).toContain('Graz');
    const search = page.getByRole('combobox', { name: 'Search places' });
    await search.fill('Graz');
    const option = page.getByRole('option', { name: /^Graz · Municipality/ });
    await expect(option).toBeVisible();
    const results = await page.getByRole('option').allTextContents();
    await option.click();
    const city = page.getByRole('complementary', { name: 'Municipality profile' });
    await expect(city.getByRole('heading', { name: 'Graz', exact: true })).toBeVisible();
    await expect(city.getByRole('region', { name: 'Population', exact: true })).toContainText(
      '2 / 2,092',
    );
    expect(new URL(page.url()).searchParams.get('city')).toBe(unitId);
    const outline = await page.evaluate(() => window.__atlas!.explorerTiles);
    expect(outline.length).toBeGreaterThan(0);
    expect(requested.filter((path) => path.endsWith('/tiles/fragments.json'))).toHaveLength(1);
    return { hover, labels, results, outline };
  };
  const summary = await capture(true);
  await page.route(
    (url) => decodeURIComponent(url.pathname) === `/releases/${id}/manifest.json`,
    (route) =>
      route.fulfill({
        json: { ...manifest, extensions: { ...manifest!.extensions, mapView: undefined } },
      }),
  );
  requested = [];
  expect(await capture(false)).toEqual(summary);
});

test('state borders and search reuse the background fragment request', async ({ page }) => {
  test.skip(!manifestFor('fixture'), 'Requires a fixture with map view sidecars');
  const fragments: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/tiles/fragments.json')) fragments.push(request.url());
  });
  await page.goto('/?release=fixture');
  const toggle = (await openLayers(page)).getByRole('checkbox', { name: 'State borders' });
  await expect(toggle).toBeEnabled();
  await expect.poll(() => fragments.length).toBe(1);
  await toggle.check();
  await expect.poll(() => page.evaluate(() => window.__atlas?.stateBordersVisible)).toBe(true);
  await page.getByRole('combobox', { name: 'Search places' }).fill('Bregenz');
  await expect(page.getByRole('option', { name: /^Bregenz · Municipality/ })).toBeVisible();
  expect(fragments).toHaveLength(1);
});
