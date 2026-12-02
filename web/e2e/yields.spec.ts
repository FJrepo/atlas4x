import AxeBuilder from '@axe-core/playwright';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import type { YieldTrace } from '../src/app/core/release/yield-trace';

const releases = new URL('../../data/releases/', import.meta.url);
const installed = (id: string | undefined) =>
  !!id && existsSync(new URL(`${id}/manifest.json`, releases));
const hasYields = (id: string | undefined) =>
  !!id && existsSync(new URL(`${id}/yields/food.json`, releases));
const editions = existsSync(releases) ? readdirSync(releases) : [];
const alias: string | undefined = existsSync(new URL('aliases.json', releases))
  ? JSON.parse(readFileSync(new URL('aliases.json', releases), 'utf8')).at
  : undefined;
const newest = (pattern: RegExp) =>
  editions
    .filter((id) => pattern.test(id))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .at(-1);
/** An Austria edition with yields: the override, the `at` alias once it has yields, else the newest rules-0.4 edition. */
const edition =
  process.env['ATLAS_YIELD_RELEASE'] ??
  (hasYields(alias) ? alias : newest(/^at-[\d.]+\+rules-0\.4\.\d+(?:\.r\d+)?$/));
const available =
  hasYields(edition) && existsSync(new URL(`${edition}/explorer/catalog.json`, releases));
/** A release without yields: the newest Austria rules-0.3 edition, else the generated mock. */
const fallback = newest(/^at-[\d.]+\+rules-0\.3\.\d+(?:\.r\d+)?$/) ?? 'mock-0.1';
const screens = process.env['ATLAS_YIELD_SCREEN_DIR'];
const query = (id: string) => `/?release=${encodeURIComponent(id)}`;

const read = (path: string) =>
  JSON.parse(readFileSync(new URL(`${edition}/${path}`, releases), 'utf8'));
const GRAZ = 'AT:gem:2026:60101';
/** Vienna's Innere Stadt hex (five pips of production) and a Fiss hex (five pips of tourism). */
const VIENNA_TILE = '634_649';
const TOURISM_TILE = '566_615';

const prepared = new WeakSet<Page>();

/** Opens a path; a page keeps the language and theme of its first call. */
async function open(
  page: Page,
  path: string,
  locale: 'de' | 'en' = 'en',
  theme: 'dark' | 'light' = 'dark',
) {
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
  await page.goto(path);
  await expect
    .poll(() => page.evaluate(() => !!(window.__atlas?.ready && window.__atlas.labelIdle)), {
      timeout: 30_000,
    })
    .toBe(true);
}

const pips = (page: Page) => page.evaluate(() => window.__atlas!.yieldPips);

test.describe('yields', () => {
  test.skip(!available, 'Requires an installed Austria edition with yields');

  test('loads nothing of the yields until the lens is chosen; the group offers the total and six yields', async ({
    page,
  }) => {
    const requests: string[] = [];
    page.on('request', (request) => requests.push(new URL(request.url()).pathname));
    await page.setViewportSize({ width: 1600, height: 1000 });
    await open(page, query(edition!));
    await page.waitForTimeout(1500);
    expect(
      requests.filter((path) =>
        /\/(yields\/|tiles\/yield\.|explorer\/municipality\/yield\.)/.test(path),
      ),
    ).toEqual([]);

    await page.getByRole('button', { name: 'All map views' }).click();
    const group = page
      .locator('#lens-menu section')
      .filter({ has: page.getByRole('heading', { name: 'Yields' }) });
    await expect(group.getByRole('button')).toHaveText([
      'All yields',
      'Food',
      'Production',
      'Gold',
      'Science',
      'Culture',
      'Tourism',
    ]);
    await group.getByRole('button', { name: 'Tourism' }).click();
    await expect.poll(() => page.evaluate(() => window.__atlas!.lens)).toBe('yield-tourism');
    const legend = page.locator('.legend');
    await expect(legend.getByRole('heading', { name: 'Tourism' })).toBeVisible();
    await expect(legend.locator('.legend-unit')).toHaveText('yield pips per tile');
    // The legend names the rule's thresholds once the trace is read.
    await expect(legend).toContainText('1: ≥ 5,000');
    await expect(legend).toContainText('5: ≥ 500,000');
    await expect(legend.locator('.yield-symbol app-yield-icon')).toHaveCount(1);
    expect(
      requests
        .filter((path) => path.includes('/tiles/yield.'))
        .map((path) => path.split('/').at(-1)),
    ).toEqual(['yield.tourism.json']);
    // Pips are too small to read at the overview and appear once hexes are large.
    expect((await pips(page)).tokens).toBe(0);
  });

  test('draws pips per hex for a yield and badges for the total view, clear of labels and landmarks', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await open(page, `${query(edition!)}&lens=yield-tourism&view=4440000,2680000,56`);
    await expect.poll(async () => (await pips(page)).tiles).toBeGreaterThan(300);
    const tourism = await pips(page);
    expect(tourism.visible).toBe(true);
    // Single yields never cover a village name.
    expect(tourism.displacedLabels).toBe(0);
    await expect(page.locator('.legend')).toContainText('Yield pip: one threshold reached');

    await open(page, `${query(edition!)}&lens=yields&view=4795000,2808500,90`);
    await expect.poll(async () => (await pips(page)).tiles).toBeGreaterThan(200);
    const total = await pips(page);
    // Badges: up to six per hex.
    expect(total.tokens).toBeGreaterThan(total.tiles);
    expect(total.tokens).toBeLessThanOrEqual(total.tiles * 6);
    // Landmark sprites keep their place over the badges.
    await expect
      .poll(() => page.evaluate(() => window.__atlas!.visibleLandmarks.length))
      .toBeGreaterThan(0);

    // Leaving the yields lenses clears the layer.
    await page.getByRole('button', { name: 'Terrain', exact: true }).click();
    await expect.poll(async () => (await pips(page)).tokens).toBe(0);
  });

  test('every pip explains itself in the tile inspector', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await open(page, `${query(edition!)}&lens=yield-production&tile=${VIENNA_TILE}`);
    const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
    const section = inspector.locator('.yield-group');
    // Open from the start while a yield lens is active.
    await expect(section).toHaveAttribute('open', '');
    const production = section.locator('[data-yield="production"]');
    const productionPips = production.getByRole('img', { name: '5 of 5 yield pips' });
    await expect(productionPips).toBeVisible();
    await expect(productionPips.locator('app-yield-icon')).toHaveCount(5);
    await expect(production.getByRole('term').locator('app-yield-icon')).toHaveCount(0);
    await expect(section.locator('summary .metric-preview')).toBeHidden();
    await expect(section.locator('.yield-pip-note')).toHaveText(
      'Yield pips are game scores. A tile earns one yield pip each time its data meets a set threshold.',
    );
    await production.getByRole('button', { name: 'Rule and sources: Production' }).click();
    const details = production.locator('.yield-more');
    await expect(details.locator('.yield-rule')).toHaveText(
      /^≈ [\d,]+ employed people by place of work ≥ 32,000 → 5 Production$/,
    );
    await expect(details).toContainText('Workplace employment');
    await expect(details).toContainText('tiles/workplace.total.json');
    await expect(details).toContainText(`${read('manifest.json').ruleset}/yield.production`);
    await expect(details.locator('.yield-steps li.earned')).toHaveCount(5);
    await expect(details.locator('.metric-sources a').first()).toBeVisible();

    // German, a multi-input rule, and a tile opened without a yield lens (the section starts closed).
    const german = await page.context().newPage();
    await open(german, `${query(edition!)}&tile=${TOURISM_TILE}`, 'de');
    const felddetails = german.getByRole('complementary', { name: 'Felddetails' });
    const yields = felddetails.locator('.yield-group');
    await expect(yields).not.toHaveAttribute('open', '');
    const summary = yields.locator('summary');
    const preview = summary.getByRole('img', { name: /Nahrung \d.*Tourismus 5/ });
    await expect(preview).toBeVisible();
    await expect(preview.locator('app-yield-icon')).toHaveCount(6);
    await summary.press('Space');
    await expect(yields).toHaveAttribute('open', '');
    await expect(preview).toBeHidden();
    const tourism = yields.locator('[data-yield="tourism"]');
    await expect(tourism.getByRole('img', { name: '5 von 5 Ertragspunkten' })).toBeVisible();
    await tourism.getByRole('button', { name: 'Regel und Quellen: Tourismus' }).click();
    await expect(tourism.locator('.yield-rule')).toHaveText(
      /^≈ [\d.]+ Nächtigungen im Sommer und Winter ≥ 500\.000 → 5 Tourismus$/,
    );
    const [q, r] = TOURISM_TILE.split('_').map(Number);
    const tiles = read('tiles/index.json') as { q: number[]; r: number[] };
    const tile = tiles.q.findIndex((column, index) => column === q && tiles.r[index] === r);
    const trace = read('yields/tourism.json') as YieldTrace;
    const decimal = new Intl.NumberFormat('de', { maximumFractionDigits: 1 });
    const sum = trace.inputs.map(({ values }) => decimal.format(values[tile]!)).join(' + ');
    await expect(tourism.locator('.yield-formula')).toHaveText(
      `${sum} = ≈ ${decimal.format(trace.score[tile]!)}`,
    );
    await expect(tourism.locator('.yield-more')).toContainText('Nächtigungen · Winter 2024/25');
  });

  test('the inspector renders the published rule cap and keeps a borderline score below it', async ({
    page,
  }) => {
    const traces: string[] = [];
    await page.route('**/metrics.json', async (route) => {
      const response = await route.fetch();
      const metrics = await response.json();
      const science = metrics.find(({ id }: { id: string }) => id === 'yield.science');
      science.scale.breaks = [0, 1, 2, 3];
      await route.fulfill({ response, json: metrics });
    });
    await page.route('**/yields/science.json', async (route) => {
      traces.push(route.request().url());
      const response = await route.fetch();
      const trace = await response.json();
      trace.thresholds = trace.thresholds.slice(0, 3);
      await route.fulfill({ response, json: trace });
    });
    await open(page, `${query(edition!)}&tile=613_604`, 'de');
    const yields = page.getByRole('complementary', { name: 'Felddetails' }).locator('.yield-group');
    await yields.locator('summary').click();
    const science = yields.locator('[data-yield="science"]');
    const pips = science.getByRole('img', { name: '0 von 3 Ertragspunkten' });
    await expect(pips.locator('app-yield-icon.empty')).toHaveCount(3);
    expect(traces).toHaveLength(0);
    await science.getByRole('button', { name: 'Regel und Quellen: Wissenschaft' }).click();
    await expect(science.locator('.yield-steps li')).toHaveCount(3);
    await expect(science.locator('.yield-rule')).toHaveText(
      '≈ 49,9 Personen ab 15 mit Tertiärabschluss < 50 → 0 Wissenschaft',
    );
    await expect(pips).toBeVisible();
  });

  test('City View sums the published municipality totals with the same icons', async ({ page }) => {
    const units = read('explorer/municipality/units.json');
    const row = units.id.indexOf(GRAZ);
    const totals = ['food', 'production', 'gold', 'science', 'culture', 'tourism'].map(
      (name) => read(`explorer/municipality/yield.${name}.json`).values[row] as number,
    );
    await page.setViewportSize({ width: 1600, height: 1000 });
    await open(page, `${query(edition!)}&city=${encodeURIComponent(GRAZ)}`);
    const card = page.locator('app-city-yields section');
    await expect(card.getByRole('heading')).toContainText(
      `${totals.reduce((sum, value) => sum + value, 0)} yield pips`,
    );
    await expect(card.locator('li app-yield-icon')).toHaveCount(6);
    await expect(card.locator('.city-yield-value')).toHaveText(totals.map(String));
    await expect(card.locator('[data-yield="production"] .city-yield-rank')).toContainText(
      /^Rank \d+ of [\d,]+$/,
    );
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`the yields section, its explanation and the City View card pass axe · ${theme}`, async ({
      page,
    }) => {
      const wcag = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];
      const serious = async (selector: string) => {
        const { violations } = await new AxeBuilder({ page })
          .include(selector)
          .withTags(wcag)
          .analyze();
        return violations
          .filter(({ impact }) => impact === 'serious' || impact === 'critical')
          .map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target.join(' ')) }));
      };
      await page.setViewportSize({ width: 1600, height: 1000 });
      await open(page, `${query(edition!)}&lens=yield-tourism&tile=${TOURISM_TILE}`, 'de', theme);
      const tourism = page.locator('.yield-group [data-yield="tourism"]');
      await tourism.locator('.metric-info').click();
      await expect(tourism.locator('.yield-rule')).toBeVisible();
      expect(await serious('.yield-group')).toEqual([]);
      await open(page, `${query(edition!)}&city=${encodeURIComponent(GRAZ)}`, 'de', theme);
      await expect(page.locator('app-city-yields section')).toBeVisible();
      expect(await serious('.city-yields')).toEqual([]);
      await page.getByRole('button', { name: 'Ratgeber' }).click();
      // With a City View open the council starts at that municipality, which has no yield line.
      await expect(page.locator('.yield-line')).toHaveCount(0);
      await page.locator('#advisor-scope').selectOption({ label: 'Österreich' });
      await expect(page.locator('.yield-line')).toBeVisible();
      await page.locator('.yield-line > summary').click();
      expect(await serious('.yield-line')).toEqual([]);
    });
  }

  test('the advisors name the area’s municipality with the most yield pips', async ({ page }) => {
    const units = read('explorer/municipality/units.json');
    const columns = ['food', 'production', 'gold', 'science', 'culture', 'tourism'].map((name) =>
      read(`explorer/municipality/yield.${name}.json`),
    );
    let leader = { name: '', total: -1 };
    units.id.forEach((id: string, row: number) => {
      if (!id.startsWith('AT:')) return;
      const values = columns.map(({ values, status }) => (status?.[row] ? null : values[row]));
      if (values.some((value) => value === null)) return;
      const total = values.reduce((sum, value) => sum + value, 0);
      if (total > leader.total) leader = { name: units.name[row], total };
    });
    await page.setViewportSize({ width: 1600, height: 1000 });
    await open(page, query(edition!));
    await page.getByRole('button', { name: 'Advisors' }).click();
    const council = page.getByRole('dialog', { name: 'Advisors' });
    await council.locator('.reading-help > summary').click();
    const line = council.locator('.yield-lead');
    const nationalLead = `${leader.name} leads with ${leader.total.toLocaleString('en')} yield pips.`;
    await expect(line).toHaveText(nationalLead);
    await page.getByLabel('Area', { exact: true }).selectOption({ label: 'Steiermark' });
    await expect(council.getByLabel('Area', { exact: true }).locator('option:checked')).toHaveText(
      'Steiermark',
    );
    await expect(line).not.toHaveText(nationalLead);
  });
});

test('a release without yields keeps its lenses, inspector and City View unchanged', async ({
  page,
}) => {
  test.skip(!installed(fallback) && fallback !== 'mock-0.1', 'Requires a release without yields');
  await page.setViewportSize({ width: 1600, height: 1000 });
  await open(page, `${query(fallback)}&lens=yields`);
  // An unknown deep-link lens falls back to the release default.
  await expect.poll(() => page.evaluate(() => window.__atlas!.lens)).not.toBe('yields');
  await page.getByRole('button', { name: 'All map views' }).click();
  await expect(page.locator('#lens-menu').getByRole('heading', { name: 'Yields' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('.map-canvas').focus();
  await page.keyboard.press('ArrowRight');
  const inspector = page.getByRole('complementary', { name: 'Tile inspector' });
  await expect(inspector).toBeVisible();
  await expect(inspector.locator('.yield-group')).toHaveCount(0);
  expect((await pips(page)).tokens).toBe(0);
});

test.describe('yield captures', () => {
  test.skip(
    !available || !screens,
    'Set ATLAS_YIELD_SCREEN_DIR and install an edition with yields',
  );

  const views = [
    { name: 'overview-total', path: '&lens=yields' },
    { name: 'tyrol-tourism', path: '&lens=yield-tourism&view=4440000,2680000,56' },
    { name: 'vienna-production', path: '&lens=yield-production&view=4795000,2808500,90' },
    { name: 'vienna-gold', path: '&lens=yield-gold&view=4795000,2808500,90' },
    { name: 'vienna-culture', path: '&lens=yield-culture&view=4795000,2808500,90' },
    { name: 'vienna-total', path: '&lens=yields&view=4795000,2808500,90' },
    { name: 'marchfeld-food', path: '&lens=yield-food&view=4822000,2816000,56' },
  ];

  for (const [width, height] of [
    [1600, 1000],
    [390, 844],
  ] as const) {
    for (const theme of ['dark', 'light'] as const) {
      for (const locale of ['de', 'en'] as const) {
        test(`${width}×${height} · ${theme} · ${locale}`, async ({ page }) => {
          test.setTimeout(150_000);
          const errors: string[] = [];
          page.on('pageerror', (error) => errors.push(error.message));
          await page.setViewportSize({ width, height });
          const prefix = join(screens!, `${width}x${height}-${theme}-${locale}`);
          mkdirSync(screens!, { recursive: true });
          for (const { name, path } of views) {
            await open(page, `${query(edition!)}${path}`, locale, theme);
            if (path.includes('view='))
              await expect.poll(async () => (await pips(page)).tiles).toBeGreaterThan(0);
            await page.waitForTimeout(600);
            await page.screenshot({ path: `${prefix}-${name}.png` });
          }
          // Inspector: the tourism rule of a Fiss hex.
          await open(
            page,
            `${query(edition!)}&lens=yield-tourism&view=4367500,2663000,60&tile=${TOURISM_TILE}`,
            locale,
            theme,
          );
          const tourism = page.locator('.yield-group [data-yield="tourism"]');
          await tourism.locator('.metric-info').click();
          await expect(tourism.locator('.yield-rule')).toBeVisible();
          await page.locator('.yield-group').scrollIntoViewIfNeeded();
          await tourism
            .locator('.yield-more')
            .evaluate((element) => element.scrollIntoView({ block: 'center' }));
          await page.waitForTimeout(400);
          await page.screenshot({ path: `${prefix}-inspector.png` });
          // City View of Graz, scrolled to the yields card.
          await open(page, `${query(edition!)}&city=${encodeURIComponent(GRAZ)}`, locale, theme);
          const card = page.locator('app-city-yields section');
          await expect(card).toBeVisible();
          await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));
          await page.waitForTimeout(400);
          await page.screenshot({ path: `${prefix}-city-graz.png` });
          expect(errors).toEqual([]);
        });
      }
    }
  }
});
