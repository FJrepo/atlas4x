import { openLayers } from './legend';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import { hexAt, tileKey, WIDTH, type Point } from '../src/app/core/grid/grid';
import type { LineLayer, TileIndex } from '../src/app/core/release/release';
import { barrierFree, type Barrier } from '../src/app/map/overlap-geometry';
import type { WonderFeature } from '../src/app/core/release/wonder-features';
import type { LandmarkHit } from '../src/app/map/landmarks/pixi-landmarks';

const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const id: string | undefined = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).at
  : undefined;
const wonderFile = new URL(`${id}/tiles/wonder-features.json`, releases);
const available = !!id && existsSync(wonderFile);
const hasLakeShapes = existsSync(new URL(`${id}/features/lake-shapes.json`, releases));
const screens = process.env['ATLAS_LM_SCREEN_DIR'];

/** Close views of the brief, with a landmark each must show (EPSG:3035 centre, CSS px per hex). */
const VIEWS = [
  { name: 'overview', view: '', expect: ['highest-peak', 'curated-stift-melk'] },
  { name: 'tyrol', view: '4437000,2686000,48', expect: hasLakeShapes ? [] : ['curated-achensee'] },
  {
    name: 'hohe-tauern',
    view: '4531000,2668000,150',
    expect: ['highest-peak', 'curated-grossglockner-hochalpenstrasse'],
  },
  {
    name: 'vienna',
    view: '4795000,2808500,150',
    expect: ['curated-stephansdom', 'curated-wiener-riesenrad'],
  },
  { name: 'wachau', view: '4722000,2808000,70', expect: ['curated-stift-melk'] },
  { name: 'salzburg', view: '4549000,2748000,110', expect: ['curated-hohensalzburg'] },
  { name: 'erzberg', view: '4691000,2725000,110', expect: ['curated-erzberg'] },
] as const;

const prepared = new WeakSet<Page>();

test('the phone overview keeps one Vienna sprite and reveals other sites on zoom', async ({
  page,
}) => {
  test.skip(!available, 'Requires the published Austria release with wonder features');
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, '&benchmark&view=4795000,2808500,7.5', 'en', 'dark');
  const vienna = ['curated-stephansdom', 'curated-wiener-riesenrad', 'curated-schoenbrunn'];
  const overview = (await landmarks(page)).filter(({ key }) => vienna.includes(key));
  expect(overview).toHaveLength(1);
  expect(overview[0].box.bottom - overview[0].box.top).toBeLessThan(27);
  await page.evaluate(() =>
    window.__atlas!.setBenchmarkView!({ x: 4795000, y: 2808500, zoom: 80 }),
  );
  await expect
    .poll(async () => (await landmarks(page)).filter(({ key }) => vienna.includes(key)).length)
    .toBeGreaterThan(1);
});

async function open(page: Page, query: string, locale: 'de' | 'en', theme: 'dark' | 'light') {
  if (!prepared.has(page)) {
    prepared.add(page);
    await page.addInitScript(
      ([locale, theme]) => {
        Object.defineProperty(navigator, 'language', { get: () => locale });
        localStorage.setItem('atlas4x.theme', theme);
      },
      [locale, theme] as const,
    );
    await page.emulateMedia({ reducedMotion: 'reduce' });
  }
  await page.goto(`/?release=at${query}`);
  await settle(page);
}

test('the Großglockner tooltip reports the landmark tile over a neighbouring hex', async ({
  page,
}) => {
  test.skip(!available, 'Requires the published Austria release with wonder features');
  await page.setViewportSize({ width: 1600, height: 1000 });
  await open(page, '&view=4531000,2668000,65', 'en', 'dark');
  const { box, name } = (await landmarks(page)).find(({ key }) => key === 'highest-peak')!;
  const canvas = (await page.locator('.map-canvas canvas').boundingBox())!;
  const view = await page.evaluate(() => window.__atlas!.view!);
  const tileAt = (x: number, y: number) => {
    const { q, r } = hexAt(
      view.x + ((x - canvas.width / 2) * WIDTH) / view.zoom,
      view.y - ((y - canvas.height / 2) * WIDTH) / view.zoom,
    );
    return tileKey(q, r);
  };
  const points = [0.2, 0.5, 0.8].flatMap((fy) =>
    [0.2, 0.5, 0.8].map((fx) => [
      box.left + (box.right - box.left) * fx,
      box.top + (box.bottom - box.top) * fy,
    ]),
  );
  const neighbour = points.find(([x, y]) => tileAt(x, y) !== '597_616');
  expect(neighbour, 'the sprite hit box reaches beyond the landmark’s tile').toBeDefined();
  const [x, y] = neighbour!;
  await page.mouse.move(canvas.x + x, canvas.y + y);
  const tooltip = page.locator('.map-tooltip');
  await expect(tooltip.locator('.tooltip-landmark')).toHaveText(name);
  // UX 2026-12-02: the tooltip names the place first and the tile ID second (muted).
  await expect(tooltip.locator('.tooltip-tile')).toContainText('597_616');
  await expect(tooltip.locator('strong')).toHaveText('Heiligenblut am Großglockner');
});

async function settle(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            !!(
              window.__atlas?.ready &&
              window.__atlas.lineIdle &&
              window.__atlas.labelIdle &&
              window.__atlas.landmarkAtlases.length &&
              window.__atlas.visibleLandmarks.length
            ),
        ),
      { timeout: 20_000 },
    )
    .toBe(true);
}

const landmarks = (page: Page): Promise<LandmarkHit[]> =>
  page.evaluate(() => [...window.__atlas!.visibleLandmarks]);

async function capture(page: Page, name: string) {
  if (!screens) return;
  mkdirSync(screens, { recursive: true });
  await page.screenshot({ path: join(screens, `${name}.png`), animations: 'disabled' });
}

test.describe('landmarks', () => {
  test.skip(!available, 'Requires the published Austria release with wonder features');

  test('decodes both landmark atlases with premultiplied alpha', async ({ page }) => {
    const modes = new Map<string, string | undefined>();
    await page.exposeFunction('recordLandmarkDecode', (url: string, mode?: string) => {
      modes.set(url.split('/').pop()!, mode);
    });
    await page.addInitScript(() => {
      const landmarks = new WeakMap<Blob, string>();
      const blob = Response.prototype.blob;
      Response.prototype.blob = async function () {
        const image = await blob.call(this);
        if (/landmarks\/landmarks-\d+\.png$/.test(this.url)) landmarks.set(image, this.url);
        return image;
      };
      const decode = window.createImageBitmap;
      window.createImageBitmap = ((image: ImageBitmapSource, ...args: unknown[]) => {
        const url = image instanceof Blob && landmarks.get(image);
        if (url) {
          const { recordLandmarkDecode } = window as unknown as {
            recordLandmarkDecode(url: string, mode?: string): Promise<void>;
          };
          void recordLandmarkDecode(url, (args[0] as ImageBitmapOptions)?.premultiplyAlpha);
        }
        return Reflect.apply(decode, window, [image, ...args]);
      }) as typeof decode;
    });
    await open(page, '', 'en', 'dark');
    await open(page, '&view=4531000,2668000,150', 'en', 'dark');
    await expect
      .poll(() => Object.fromEntries(modes))
      .toEqual({
        'landmarks-64.png': 'premultiply',
        'landmarks-160.png': 'premultiply',
      });
  });

  for (const [width, height] of [
    [1600, 1000],
    [390, 844],
  ] as const) {
    for (const theme of ['dark', 'light'] as const) {
      for (const locale of ['en', 'de'] as const) {
        test(`views · ${width}×${height} · ${theme} · ${locale}`, async ({ page }) => {
          test.setTimeout(90_000);
          const phone = width === 390;
          await page.setViewportSize({ width, height });
          const errors: string[] = [];
          page.on('pageerror', (error) => errors.push(error.message));
          for (const { name, view, expect: keys } of VIEWS) {
            await open(page, view ? `&view=${view}` : '', locale, theme);
            const shown = await landmarks(page);
            const ids = shown.map(({ key }) => key);
            if (name === 'overview') {
              const sprites = shown.filter(({ key }) => !key.startsWith('park-'));
              const minimum = hasLakeShapes ? 10 : 11;
              expect(sprites.length).toBeGreaterThanOrEqual(phone ? 4 : minimum);
              expect(sprites.length).toBeLessThanOrEqual(20);
              // The atlas for close views is not fetched on the overview.
              expect(await page.evaluate(() => window.__atlas!.landmarkAtlases)).toEqual([64]);
              if (hasLakeShapes) expect(ids).not.toContain('largest-lake');
            }
            if (name === 'tyrol' && hasLakeShapes) expect(ids).not.toContain('curated-achensee');
            for (const key of keys) {
              if (phone && name === 'overview' && key === 'highest-peak') continue;
              expect(ids, `${name}: ${key}`).toContain(key);
            }
            const sprites = shown.filter(({ site }) => site);
            const pinned = ({ site, foot }: LandmarkHit) =>
              site?.x === foot?.x && site?.y === foot?.y;
            for (const [i, first] of sprites.entries()) {
              // The hit box spans 84% of the sprite. Even the widest footprint is capped at 92 px.
              const a = first.box;
              expect(a.bottom - a.top).toBeLessThanOrEqual(92 * 0.84 + 0.01);
              for (const second of sprites.slice(i + 1)) {
                const b = second.box;
                const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                // The layout can retain up to 3 px at a transparent rim during zoom.
                if (overlapX > 3.01 && overlapY > 3.01) {
                  // At close zoom a blocked sprite falls back to its true site even in a tight cluster.
                  expect(Number(view.split(',')[2])).toBeGreaterThanOrEqual(90);
                  expect(pinned(first) || pinned(second)).toBe(true);
                }
              }
            }
            await capture(page, `${width}x${height}-${theme}-${locale}-${name}`);
          }
          expect(errors).toEqual([]);
        });
      }
    }
  }

  test('a click opens the wonder card, the toggle hides the layer, hover names it', async ({
    page,
  }) => {
    const features: WonderFeature[] = JSON.parse(readFileSync(wonderFile, 'utf8'));
    const melk = features.find(({ id }) => id === 'curated-stift-melk')!;
    await page.setViewportSize({ width: 1600, height: 1000 });
    // Keep a detail zoom so opening the inspector tests stable sprite offsets at the same scale.
    await open(page, '&view=4570000,2745000,15', 'en', 'dark');
    const sprite = (await landmarks(page)).find(({ key }) => key === melk.id)!;
    expect(sprite).toBeDefined();
    const x = (sprite.box.left + sprite.box.right) / 2;
    const y = (sprite.box.top + sprite.box.bottom) / 2;
    const canvas = (await page.locator('.map-canvas canvas').boundingBox())!;
    await page.mouse.move(canvas.x + x, canvas.y + y);
    await expect(page.locator('.map-tooltip .tooltip-landmark')).toHaveText(melk.name.en);
    await expect(page.locator('.map-canvas canvas')).toHaveCSS('cursor', 'pointer');
    // Selecting a landmark must not rearrange the sprites: same set, same positions relative to each other
    // (the camera may pan as a whole when the inspector opens).
    const relative = (all: Awaited<ReturnType<typeof landmarks>>) => {
      const origin = all.find(({ key }) => key === melk.id)!.box;
      return Object.fromEntries(
        all.map(({ key, box }) => [
          key,
          [Math.round(box.left - origin.left), Math.round(box.top - origin.top)],
        ]),
      );
    };
    const beforeAll = await landmarks(page);
    const before = relative(beforeAll);
    await page.mouse.click(canvas.x + x, canvas.y + y);
    const card = page.locator('app-wonder-card').filter({ hasText: melk.name.en });
    await expect(card.getByRole('heading', { name: melk.name.en })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__atlas!.selected)).not.toBeNull();
    // Sprites near the opening inspector may move or hide to make room; every other sprite keeps its place.
    const panel = (await page
      .getByRole('complementary', { name: 'Tile inspector' })
      .boundingBox())!;
    const clear = new Set(
      beforeAll.filter(({ box }) => canvas.x + box.right < panel.x - 160).map(({ key }) => key),
    );
    const pick = (all: Record<string, number[]>) =>
      Object.fromEntries(Object.entries(all).filter(([key]) => clear.has(key)));
    expect(clear.size).toBeGreaterThan(5);
    await expect.poll(async () => pick(relative(await landmarks(page)))).toEqual(pick(before));

    const toggle = (await openLayers(page)).getByRole('checkbox', {
      name: 'Wonders on the map',
      exact: true,
    });
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await expect.poll(async () => (await landmarks(page)).length).toBe(0);
    await toggle.check();
    await expect.poll(async () => (await landmarks(page)).length).toBeGreaterThan(5);
  });

  test('close landmark feet stay inside their tile and on the same side of published barriers', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1500, height: 980 });
    await open(page, '&view=4794640,2809083,200&benchmark', 'de', 'dark');
    const data = <T>(path: string): T =>
      JSON.parse(readFileSync(new URL(`${id}/${path}`, releases), 'utf8'));
    const { q, r } = data<TileIndex>('tiles/index.json');
    const features = data<WonderFeature[]>('tiles/wonder-features.json');
    const byId = new Map(features.map((feature) => [feature.id, feature]));
    const barriers: Barrier[] = ['rivers', 'roads-major'].flatMap((layer) =>
      data<LineLayer>(`lines/${layer}.json`)
        .features.filter(({ class: rank }) => layer === 'rivers' || rank <= 2)
        .flatMap(({ coords }) =>
          coords.slice(1).map((b, i) => ({
            a: coords[i],
            b,
            width: 0,
            water: layer === 'rivers',
          })),
        ),
    );
    const vienna = await landmarks(page);
    expect(vienna.map(({ key }) => key)).toEqual(
      expect.arrayContaining([
        'curated-stephansdom',
        'curated-schoenbrunn',
        'curated-wiener-riesenrad',
      ]),
    );
    const prior = new Map<string, Point>();
    const check = (shown: LandmarkHit[], zoom: number): Set<string> => {
      const displaced = new Set<string>();
      for (const { key, tile, wonderId, site, foot } of shown) {
        if (!site || !foot) continue;
        const { x, y } = byId.get(wonderId)!.sites.find((spot) => spot.tile === tile)!;
        const origin: Point = [x, y];
        const dx = foot.x - site.x;
        const dy = foot.y - site.y;
        const length = Math.hypot(dx, dy);
        expect(length, key).toBeLessThanOrEqual(28.01);
        if (length < 0.01) continue;
        const point: Point = [origin[0] + (dx * WIDTH) / zoom, origin[1] - (dy * WIDTH) / zoom];
        expect(hexAt(...point), key).toEqual({ q: q[tile], r: r[tile] });
        expect(barrierFree(origin, point, barriers), key).toBe(true);
        const last = prior.get(key);
        if (last) expect(dx * last[0] + dy * last[1], key).toBeGreaterThan(0);
        prior.set(key, [dx, dy]);
        displaced.add(key);
      }
      return displaced;
    };
    const checkView = async (x: number, y: number, zoom: number, landmark: string) => {
      await page.evaluate((view) => window.__atlas!.setBenchmarkView!(view), { x, y, zoom });
      await expect.poll(() => page.evaluate(() => window.__atlas!.view!.zoom)).toBeCloseTo(zoom);
      await expect
        .poll(async () => (await landmarks(page)).map(({ key }) => key))
        .toContain(landmark);
      await settle(page);
      return check(await landmarks(page), zoom);
    };
    const cathedral = 'curated-stephansdom';
    expect(check(vienna, 200).has(cathedral)).toBe(true);
    for (const zoom of [198, 202, 200]) {
      expect((await checkView(4794640, 2809083, zoom, cathedral)).has(cathedral)).toBe(true);
    }
    // The Innsbruck settlement footprint and the Inn together block a short nudge.
    const roof = 'curated-goldenes-dachl';
    for (const zoom of [200, 198, 202, 200]) {
      expect((await checkView(4426945, 2684713, zoom, roof)).has(roof)).toBe(false);
    }
  });

  test('the Wonders index is the keyboard path and keeps the chosen landmark on the map', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await open(page, '', 'de', 'light');
    const trigger = page.getByRole('button', { name: 'Wunder', exact: true });
    await trigger.focus();
    await page.keyboard.press('Enter');
    const index = page.getByRole('dialog', { name: 'Wunder', exact: true });
    await index.getByRole('searchbox').fill('Lurgrotte');
    await index.getByRole('button', { name: /^Lurgrotte/ }).focus();
    await page.keyboard.press('Enter');
    await expect(index).toHaveCount(0);
    await expect(
      page.locator('app-wonder-card').getByRole('heading', { name: 'Lurgrotte' }),
    ).toBeVisible();
    // A tier 2 landmark is not on the overview, but the selected one is.
    await expect
      .poll(async () => (await landmarks(page)).map(({ key }) => key))
      .toContain('curated-lurgrotte');
  });

  test('phone: a tap on a landmark opens the card in the bottom sheet', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, '&view=4795000,2808500,150', 'en', 'dark');
    const sprite = (await landmarks(page)).find(({ key }) => key === 'curated-stephansdom')!;
    expect(sprite).toBeDefined();
    const canvas = (await page.locator('.map-canvas canvas').boundingBox())!;
    await page.mouse.click(
      canvas.x + (sprite.box.left + sprite.box.right) / 2,
      canvas.y + (sprite.box.top + sprite.box.bottom) / 2,
    );
    await expect(
      page.locator('app-wonder-card').getByRole('heading', { name: "St. Stephen's Cathedral" }),
    ).toBeVisible();
  });
});
