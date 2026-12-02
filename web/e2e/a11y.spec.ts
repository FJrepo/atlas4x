import { openHeaderOptions } from './masthead';
import { legendDisclosure } from './legend';
import AxeBuilder from '@axe-core/playwright';
import type { NodeResult } from 'axe-core';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Message } from '../src/app/core/i18n/i18n';

const evidence = process.env['ATLAS_A11Y_SCREEN_DIR'];
const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const at: string | undefined = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).at
  : undefined;
const useAustria =
  !process.env['ATLAS_A11Y_MOCK'] &&
  at &&
  existsSync(new URL(at + '/tiles/wonder-features.json', releases));
const release = useAustria ? 'at' : 'mock-0.1-public';
const city = useAustria ? 'Graz' : 'Tannengrund';
const wonder = useAustria ? /^Neusiedler See \/ Fertő/ : /^Testarchiv|^Fixture archive/;
const wcagTags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];

async function supplementMockRelease(page: Page) {
  // Supply the optional data needed for Wonders and all seven City View tabs on a clean checkout.
  const root = '/releases/mock-0.1-public/';
  const catalogPath = 'explorer/catalog.json';
  const [units, catalog] = await Promise.all(
    ['admin/units.json', catalogPath].map(async (path) => {
      const response = await page.request.get(root + path);
      return response.json();
    }),
  );
  const {
    tile,
    centroid: [x, y],
    id,
  } = units.find(({ name }: { name: string }) => name === city);
  const wonders = [
    {
      id: 'fixture-archive',
      kind: 'curated',
      name: { de: 'Testarchiv', en: 'Fixture archive' },
      reason: { de: 'Ein fiktives Archiv.', en: 'A fictional archive.' },
      sources: ['synthetic'],
      sites: [
        {
          id: 'fixture-archive',
          qid: 'Q1',
          name: { de: 'Archiv', en: 'Archive' },
          tile,
          x,
          y,
          municipalities: [id],
        },
      ],
    },
  ];
  const level = 'municipality';
  const files: Record<string, unknown> = {
    'tiles/wonder-features.json': wonders,
    [catalogPath]: catalog,
  };
  for (const [column, label, unit, kind, values] of [
    [
      'education.tertiary',
      { de: 'Tertiärabschluss', en: 'Tertiary education' },
      'share',
      'intensive',
      [0.23, 0.28, 0.31],
    ],
    [
      'workplace.total',
      { de: 'Arbeitsplätze', en: 'Workplaces' },
      'jobs',
      'extensive',
      [900, 1200, 1500],
    ],
  ] as const) {
    catalog.columns.push({
      id: column,
      level,
      label,
      unit,
      kind,
      method: 'measured',
      aggregation: 'observation',
      sources: ['synthetic'],
    });
    files[`explorer/${level}/${column}.json`] = { column, level, values };
  }
  const hashes: Record<string, string> = {};
  for (const [file, contents] of Object.entries(files)) {
    const body = JSON.stringify(contents);
    hashes[file] = 'sha256:' + createHash('sha256').update(body).digest('hex');
    await page.route('**' + root + file, (route) =>
      route.fulfill({ body, contentType: 'application/json' }),
    );
  }
  await page.route('**' + root + 'manifest.json', async (route) => {
    const original = await route.fetch();
    const manifest = await original.json();
    Object.assign(manifest.files, hashes);
    await route.fulfill({ response: original, json: manifest });
  });
  await page.route('**/releases/index.json', (route) =>
    route.fulfill({ json: [{ id: release, title: { de: 'Testregion', en: 'Fixture region' } }] }),
  );
}

async function activate(control: Locator) {
  await control.press('Enter');
}

async function expectFocus(control: Locator) {
  await expect(control).toBeFocused();
  expect(
    await control.evaluate(
      (el) => el.matches(':focus-visible') && parseFloat(getComputedStyle(el).outlineWidth) > 0,
    ),
  ).toBe(true);
}

async function checkModal(page: Page, dialog: Locator) {
  await expect(dialog.and(page.locator(':modal'))).toBeVisible();
  const stops = dialog.locator('button, a[href], input, select, summary').filter({ visible: true });
  // Cities wraps to the end of the full list, which may be outside the rendered slice.
  const virtualResults = dialog.locator('.virtual-cities [aria-setsize]');
  const size = (await virtualResults.count())
    ? await virtualResults.first().getAttribute('aria-setsize')
    : null;
  const last = size
    ? virtualResults.and(dialog.locator(`[aria-posinset="${size}"]`)).locator('.row-pin')
    : stops.last();
  for (const [from, to, key] of [
    [stops.first(), last, 'Shift+Tab'],
    [last, stops.first(), 'Tab'],
  ] as const) {
    await from.focus();
    // Chromium can visit the browser chrome between the two ends of a native dialog.
    for (let step = 0; step < 3; step++) {
      await page.keyboard.press(key);
      expect(
        await dialog.evaluate((el) => {
          const active = el.ownerDocument.activeElement;
          return el.contains(active) || active === el.ownerDocument.body;
        }),
      ).toBe(true);
      if (
        (size && key === 'Shift+Tab') ||
        (await to.evaluate((el) => el === el.ownerDocument.activeElement))
      )
        break;
    }
    await expectFocus(to);
  }
}

async function falsePositive(page: Page, rule: string, node: NodeResult) {
  const [selector] = node.target;
  if (typeof selector !== 'string') return false;
  if (rule === 'scrollable-region-focusable') {
    // The focused composite already scrolls these children through its arrow-key handler.
    return page
      .locator(selector)
      .evaluate((el) =>
        el.matches('app-place-search .matches, #atlas-explorer .grid > .table-scroll'),
      );
  }
  if (rule !== 'color-contrast') return false;
  // Axe samples the light top-layer popover behind header button labels covered by it.
  return page.locator(selector).evaluate((el) => {
    const popover = document.querySelector('#vintage-details:popover-open');
    if (!popover || !el.matches('.masthead button') || popover.contains(el)) return false;
    const text = document.createRange();
    text.selectNodeContents(el);
    const label = text.getBoundingClientRect();
    const cover = popover.getBoundingClientRect();
    return (
      label.left >= cover.left &&
      label.right <= cover.right &&
      label.top >= cover.top &&
      label.bottom <= cover.bottom
    );
  });
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  for (const theme of ['dark', 'light']) {
    for (const language of ['de', 'en'] as const) {
      const variant = `${viewport.width}x${viewport.height}-${theme}-${language}`;
      const wondersOptions = { tag: theme === 'dark' && language === 'en' ? '@smoke' : [] };
      test.describe(variant, () => {
        test.use({
          viewport,
          locale: language === 'de' ? 'de-AT' : 'en-US',
          reducedMotion: 'reduce',
        });
        test('Wonders dialog WCAG 2.2 AA', wondersOptions, async ({ page }) => {
          // Several axe scans of the full dialog exceed 30 s on hosted CI runners (2 vCPU, software WebGL).
          test.slow(!!process.env['CI'], 'repeated axe scans on hosted runners');
          await page.addInitScript((value) => localStorage.setItem('atlas4x.theme', value), theme);
          if (!useAustria) await supplementMockRelease(page);
          await page.goto('/?release=' + release);
          const trigger = page.getByRole('button', {
            name: language === 'de' ? 'Wunder' : 'Wonders',
            exact: true,
          });
          await activate(trigger);
          const dialog = page.locator('app-wonders-index dialog');
          const search = dialog.getByRole('searchbox');
          await expectFocus(search);
          await expect(dialog.locator('li button').first()).toBeVisible();
          await checkModal(page, dialog);
          await search.focus();

          async function scan() {
            const { violations } = await new AxeBuilder({ page })
              .include('app-wonders-index dialog')
              .withTags(wcagTags)
              .analyze();
            expect(
              violations.map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target }) => target) })),
            ).toEqual([]);
          }

          await scan();
          await search.fill(
            useAustria ? 'Wallsee' : language === 'de' ? 'Testarchiv' : 'Fixture archive',
          );
          await expect(dialog.getByRole('status')).toHaveText(
            language === 'de' ? '1 Treffer' : '1 result',
          );
          if (useAustria) {
            const locations = dialog.getByRole('button', { name: /^25 (Standorte|locations)/ });
            await locations.press('Enter');
            await expect(locations).toHaveAttribute('aria-expanded', 'true');
          }
          await scan();
          await search.fill('xyz');
          const reset = dialog.getByRole('button', {
            name: language === 'de' ? 'Filter zurücksetzen' : 'Reset filter',
          });
          await expect(reset).toBeVisible();
          await scan();
          await reset.press('Enter');
          await expectFocus(search);
          await page.keyboard.press('Escape');
          await expect(dialog).toBeHidden();
          await expectFocus(trigger);
        });

        test('WCAG 2.2 AA screens', async ({ page }, testInfo) => {
          test.setTimeout(150_000);
          const labels: Record<Message, string> = JSON.parse(
            readFileSync(
              new URL('../src/assets/i18n/' + language + '.json', import.meta.url),
              'utf8',
            ),
          );
          const text = (key: Message) => labels[key];
          const button = (key: Message) =>
            page.getByRole('button', { name: text(key), exact: true });
          const captureDir = evidence ? join(evidence, variant) : undefined;
          if (captureDir) mkdirSync(captureDir, { recursive: true });
          const scans: Record<string, unknown> = {};

          async function scan(screen: string) {
            await page.evaluate(() => document.fonts.ready.then(() => undefined));
            if (captureDir) {
              await page.screenshot({
                path: join(captureDir, screen + '.png'),
                animations: 'disabled',
              });
            }
            const { violations, incomplete } = await new AxeBuilder({ page })
              .withTags(wcagTags)
              .analyze();
            scans[screen] = { violations, incomplete };
            if (captureDir)
              writeFileSync(join(captureDir, 'axe.json'), JSON.stringify(scans, null, 2));
            await testInfo.attach(screen + ' axe', {
              body: JSON.stringify({ violations, incomplete }),
              contentType: 'application/json',
            });
            const failures = [];
            for (const { id, impact, nodes } of violations) {
              if (impact !== 'serious' && impact !== 'critical') continue;
              for (const node of nodes) {
                if (!(await falsePositive(page, id, node))) {
                  failures.push({ id, target: node.target, summary: node.failureSummary });
                }
              }
            }
            expect.soft(failures, screen).toEqual([]);
          }

          await page.addInitScript((value) => localStorage.setItem('atlas4x.theme', value), theme);
          if (!useAustria) await supplementMockRelease(page);
          await page.goto('/?release=invalid%20edition');
          const recovery = page.locator('.release-recovery');
          await expect(recovery.getByRole('link')).toHaveText(text('openDefaultEdition'));
          await expect(recovery.getByRole('combobox')).toBeVisible();
          await scan('release-recovery');
          if (useAustria) await activate(recovery.getByRole('link'));
          else await recovery.getByRole('combobox').selectOption(release);
          const map = page.locator('.map-canvas');
          const legend = legendDisclosure(page);
          await expect(map.locator('canvas')).toBeVisible();
          await expect(page.locator('.map-meta .legend')).toBeVisible();
          await expect(page.locator('html')).toHaveAttribute('lang', language);
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
          const signsTrigger = page.locator('.legend-signs-trigger');
          if (await signsTrigger.count()) {
            await activate(signsTrigger);
            await expect(page.locator('#legend-signs app-map-legend-signs')).toBeVisible();
            await scan('map');
            await page.keyboard.press('Escape');
            await expectFocus(signsTrigger);
          } else {
            if ((await legend.getAttribute('aria-expanded')) === 'false') await activate(legend);
            await expect(page.locator('.legend-sheet app-map-legend-signs')).toBeVisible();
            await scan('map');
            await page.keyboard.press('Escape');
            await expectFocus(legend);
          }

          const lenses = page.locator('.lens-menu-trigger');
          await activate(lenses);
          await expect(page.locator('#lens-menu')).toBeVisible();
          await scan('lens-menu');
          await page.keyboard.press('Tab');
          await expectFocus(page.locator('#lens-menu button').first());
          await page.keyboard.press('Escape');
          await expectFocus(lenses);
          const layers = page.locator('.layers-trigger');
          if (await layers.isVisible()) {
            await activate(layers);
            await expect(page.locator('#mobile-layers')).toBeVisible();
            await scan('layers');
            await page.keyboard.press('Tab');
            await expectFocus(page.locator('#mobile-layers input').first());
            await page.keyboard.press('Escape');
            await expectFocus(layers);
          }
          const dockHelp = page.locator('.dock-help');
          if (await dockHelp.isVisible()) {
            const masthead = page.locator('.masthead');
            await expect(page.locator('.bottom-bar')).toHaveCSS(
              'background-color',
              await masthead.evaluate((bar) => getComputedStyle(bar).backgroundColor),
            );
            await dockHelp.focus();
            await expectFocus(dockHelp);
            expect(
              await dockHelp.evaluate((button) => {
                const style = getComputedStyle(button);
                return (
                  style.getPropertyValue('--focus') === style.getPropertyValue('--masthead-focus')
                );
              }),
            ).toBe(true);
            await activate(dockHelp);
            await expect(page.locator('#atlas-help')).toBeVisible();
            await page.keyboard.press('Escape');
            await expectFocus(dockHelp);
          }
          const details = page.locator('[popovertarget="vintage-details"]:visible');
          await activate(details);
          const vintage = page.locator('#vintage-details');
          await expect(vintage).toBeVisible();
          await scan('release-details');
          await page.keyboard.press('Tab');
          await expectFocus(vintage);
          if (await vintage.evaluate((el) => el.scrollHeight > el.clientHeight)) {
            await page.keyboard.press('PageDown');
            await expect.poll(() => vintage.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
          }
          await page.keyboard.press('Escape');
          await expectFocus(details);
          await activate(details);
          await page.keyboard.press('Tab');
          await expectFocus(vintage);
          await page.keyboard.press('Tab');
          await expectFocus(vintage.locator('.vintage-close'));
          const summaries = await vintage.locator('summary').all();
          for (const summary of summaries) {
            await page.keyboard.press('Tab');
            await expectFocus(summary);
          }
          const picker = vintage.getByRole('combobox');
          if (await picker.count()) {
            await page.keyboard.press('Tab');
            await expectFocus(picker);
          }
          await page.keyboard.press('Tab');
          await expect(vintage).toBeHidden();

          await map.press('ArrowRight');
          await expectFocus(map);
          const inspector = page.locator('app-tile-inspector');
          await expect(inspector).toBeVisible();
          await scan('inspector');
          await activate(button('closeInspector'));

          const search = page.getByRole('combobox', { name: text('placeSearch') });
          await page.keyboard.press('/');
          await expect(search).toBeFocused();
          await search.fill(city);
          await expect(
            page.getByRole('option', { name: new RegExp('^' + city) }).first(),
          ).toBeVisible();
          await scan('search-results');
          if ((await page.locator('#place-matches').getByRole('option').count()) > 1) {
            await search.press('ArrowDown');
            await expect(search).toHaveAttribute('aria-activedescendant', 'place-match-1');
            await search.press('ArrowUp');
          }
          await search.press('Escape');
          await expect(search).toHaveAttribute('aria-expanded', 'false');
          await expectFocus(search);
          await search.press('Tab');

          await activate(button('explorer'));
          const explorer = page.locator('#atlas-explorer');
          const grid = explorer.getByRole('grid');
          await expect(grid.getByRole('gridcell').first()).toBeVisible();
          await scan('explorer');
          await grid.press('ArrowDown');
          await expectFocus(grid);
          await expect(grid).toHaveAttribute('aria-activedescendant', 'explorer-row-1');
          const table = grid.locator('.table-scroll');
          if (await table.evaluate((el) => el.scrollWidth > el.clientWidth)) {
            await grid.press('ArrowRight');
            await expect.poll(() => table.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
          }
          const scatter = explorer.getByRole('button', {
            name: text(viewport.width === 390 ? 'explorerPlot' : 'scatter'),
            exact: true,
          });
          if (await scatter.isVisible()) {
            await activate(scatter);
            await expect(explorer.locator('.chart canvas')).toBeVisible();
            await scan('explorer-plot');
            if (viewport.width === 390)
              await activate(explorer.getByRole('button', { name: text('scatterSettings') }));
            const colour = explorer.getByRole('combobox', { name: text('scatterColourBy') });
            await colour.focus();
            await expectFocus(colour);
            await colour.press('Home');
            await expect(colour).toHaveValue('state');
            await expect(
              explorer.getByRole('checkbox', { name: text('scatterSizeByPopulation') }),
            ).toBeChecked();
            await scan('explorer-plot-options');
            await activate(button('scatterRange'));
            await expect(explorer.locator('#scatter-range input').first()).toBeFocused();
            await scan('explorer-plot-range');
          }
          await activate(button('closeExplorer'));

          const cities = button('cities');
          await activate(cities);
          const cityIndex = page.getByRole('dialog', { name: text('cities'), exact: true });
          await expect(cityIndex.locator('li button').first()).toBeVisible();
          await scan('cities');
          await checkModal(page, cityIndex);
          await page.keyboard.press('Escape');
          await expect(page.locator('app-cities-index')).toHaveCount(0);
          await expectFocus(cities);
          await activate(cities);
          const citySearch = cityIndex.getByRole('searchbox');
          await expectFocus(citySearch);
          await citySearch.fill(city);
          const cityResult = cityIndex
            .getByRole('button', { name: new RegExp('^' + city + ' ') })
            .first();
          await expect(cityResult).toBeVisible();
          await page.keyboard.press('Tab');
          await expectFocus(cityResult);
          await page.keyboard.press('Enter');
          const cityView = page.locator('app-city-panel');
          await expectFocus(page.locator('.city-drawer'));
          const tabs = cityView.getByRole('tab');
          await expect(tabs).toHaveCount(7);
          for (const key of [
            'overview',
            'people',
            'work',
            'environment',
            'heritage',
            'advisors',
            'sources',
          ]) {
            const tab = cityView.locator('#city-tab-' + key);
            await expect(tab).toHaveAttribute('aria-selected', 'true');
            await expect(tab).toHaveAttribute('aria-controls', 'city-panel-' + key);
            await expect(cityView.getByRole('tabpanel')).toHaveAttribute('id', 'city-panel-' + key);
            if (key === 'environment')
              await expect(cityView.locator('#city-terrain')).toBeVisible();
            await scan('city-' + key);
            if (key !== 'sources') await tab.press('ArrowRight');
          }
          await activate(button('closeCity'));
          await expect(cityView).toHaveCount(0);
          await expectFocus(map);

          const advisors = button('advisors');
          await activate(advisors);
          const council = page.getByRole('dialog', { name: text('advisors'), exact: true });
          if (useAustria) {
            await activate(council.locator('.topic > summary').first());
            await activate(council.locator('.topic[open] .more').first());
          } else {
            await expect(council.locator('app-advisor-statements .empty')).toBeVisible();
          }
          await scan('advisors');
          await checkModal(page, council);
          await page.keyboard.press('Escape');
          await expectFocus(advisors);

          const wonders = button('wonders');
          await activate(wonders);
          const wonderIndex = page.getByRole('dialog', { name: text('wonders'), exact: true });
          const entry = wonderIndex.getByRole('button', { name: wonder }).first();
          const featuredEntry = useAustria
            ? wonderIndex.getByRole('button', { name: new RegExp('^' + text('wonderRecordLake')) })
            : entry;
          await expect(featuredEntry).toBeVisible();
          await scan('wonders-index');
          await checkModal(page, wonderIndex);
          await page.keyboard.press('Escape');
          await expect(page.locator('app-wonders-index')).toHaveCount(0);
          await expectFocus(wonders);
          await activate(wonders);
          const wonderSearch = wonderIndex.getByRole('searchbox');
          await expectFocus(wonderSearch);
          await wonderSearch.fill(
            useAustria
              ? 'Neusiedler See / Ferto'
              : language === 'de'
                ? 'Testarchiv'
                : 'Fixture archive',
          );
          await expect(entry).toBeVisible();
          await page.keyboard.press('Tab');
          await expectFocus(entry);
          await page.keyboard.press('Enter');
          const card = inspector
            .locator('app-wonder-card')
            .filter({ has: page.getByRole('heading', { name: wonder }) })
            .first();
          await expect(card).toBeVisible();
          await expectFocus(inspector.locator('.inspector-body'));
          const sources = card.locator('details');
          await activate(sources.locator('summary'));
          await expect(sources).toHaveAttribute('open', '');
          if (viewport.width === 390) {
            const links = sources.getByRole('link');
            await expect(links.first()).toBeVisible();
            for (const link of await links.all()) {
              await expect.soft
                .poll(() =>
                  link.evaluate((element) => {
                    const { width, height } = element.getBoundingClientRect();
                    return Math.min(width, height);
                  }),
                )
                .toBeGreaterThanOrEqual(24);
            }
          }
          await scan('wonder-card');
          await activate(button('closeInspector'));

          for (const [key, id, screen] of [
            ['about', 'about-sources', 'about-sources'],
            ['help', 'atlas-help', 'help'],
          ] as const) {
            await openHeaderOptions(page);
            const trigger = button(key);
            await activate(trigger);
            const dialog = page.locator('dialog#' + id);
            await expect(dialog).toBeVisible();
            await scan(screen);
            await checkModal(page, dialog);
            await page.keyboard.press('Escape');
            await expectFocus(viewport.width === 390 ? button('atlasOptions') : trigger);
          }
          await page.keyboard.press('/');
          await expectFocus(search);
          await search.fill(city);
          await expect(search).toHaveAttribute('aria-activedescendant', 'place-match-0');
          await search.press('Enter');
          await expectFocus(page.locator('.city-drawer'));
        });
      });
    }
  }
}
