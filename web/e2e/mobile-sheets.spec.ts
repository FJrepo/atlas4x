import { existsSync, readFileSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { center, WIDTH } from '../src/app/core/grid/grid';
import type {} from '../src/app/app';

const aliases = new URL('../../data/releases/aliases.json', import.meta.url);
const edition = existsSync(aliases) && JSON.parse(readFileSync(aliases, 'utf8')).at;
const unitsFile = new URL(
  `../../data/releases/${edition}/explorer/municipality/units.json`,
  import.meta.url,
);

async function fitsWidth(element: Locator) {
  await expect(element).toBeVisible();
  expect(
    await element.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return (
        rect.left >= -1 && rect.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1
      );
    }),
  ).toBe(true);
}

async function aboveDock(page: Page, sheet: Locator) {
  await fitsWidth(sheet);
  const dock = await page.locator('.bottom-bar').boundingBox();
  const box = await sheet.boundingBox();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(dock!.y + 1);
}

async function wholeWord(element: Locator, word: string) {
  await expect(element).toContainText(word);
  // A range splits into one rectangle per rendered line. Also catch whole words clipped by their box.
  expect(
    await element.evaluate((el, word) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const start = node.textContent!.indexOf(word);
        if (start < 0) continue;
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + word.length);
        const rects = Array.from(range.getClientRects());
        const box = el.getBoundingClientRect();
        return (
          rects.length === 1 && rects[0].left >= box.left - 1 && rects[0].right <= box.right + 1
        );
      }
      return false;
    }, word),
  ).toBe(true);
}

for (const [width, height] of [
  [360, 780],
  [390, 844],
]) {
  test.describe(`Phone sheets at ${width}px`, () => {
    test.use({ viewport: { width, height }, isMobile: true, hasTouch: true });
    test.skip(
      !existsSync(unitsFile),
      'Uses the installed Austrian municipality and lens catalogue',
    );
    test('dock, legend and menus fit the screen and keep their last control reachable', async ({
      page,
    }) => {
      await page.goto('/?release=at&lang=de&lens=density');
      const dock = page.locator('.lens-cluster');
      await expect(dock.locator('.lens-menu-short')).toHaveText('Bevölkerungsdichte');
      await expect(dock.locator('.lens-menu-trigger .panel-chevron')).toBeVisible();
      await fitsWidth(dock);
      await wholeWord(dock.locator('.lens-menu-short'), 'Bevölkerungsdichte');
      await wholeWord(dock.locator('.layers-trigger'), 'Ebenen');
      await page.locator('.legend-heading').tap();
      const legend = page.locator('.legend-sheet');
      await aboveDock(page, legend);
      await fitsWidth(legend.locator('.legend-sheet-scroll'));
      await fitsWidth(legend.locator('.sign-grid').first());
      for (const id of ['low', 'high']) await fitsWidth(legend.locator('.ramp-' + id));
      await legend.locator('.legend-close').tap();
      await dock.locator('.lens-menu-trigger').tap();
      const views = page.locator('#lens-menu');
      await aboveDock(page, views);
      const title = views.getByRole('heading', { name: 'Ansichten', exact: true });
      await expect(title).toBeInViewport({ ratio: 1 });
      const header = await page.locator('.masthead').boundingBox();
      expect((await views.boundingBox())!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
      const selected = views.locator('button[aria-pressed="true"]');
      await expect(selected).toBeInViewport({ ratio: 1 });
      await expect
        .poll(() =>
          selected.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          }),
        )
        .toBe(true);
      await views.locator('.lens-menu-groups button').last().scrollIntoViewIfNeeded();
      await views.getByRole('button', { name: 'Schließen', exact: true }).tap();
      await dock.locator('.layers-trigger').tap();
      await aboveDock(page, page.locator('#mobile-layers'));
      await page.keyboard.press('Escape');
      await page.locator('.map-credit').getByRole('link', { name: 'Info & Quellen' }).tap();
      const sources = page.locator('#about-sources[open]');
      await aboveDock(page, sources);
      await sources.locator('.credit-list li').last().scrollIntoViewIfNeeded();
      expect(
        await sources.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
      ).toBeLessThanOrEqual(30);
    });

    test('neighbour actions and expanded method details have a single reachable reading area', async ({
      page,
    }) => {
      const sheet = page.getByRole('complementary', { name: /Tile inspector|Felddetails/ });
      const inspector = sheet.locator('app-tile-inspector');
      await page.goto('/?release=at&lang=en&lens=population&tile=586_634');
      // The inspector content can be taller than the sheet that clips it.
      await aboveDock(page, sheet);
      const reach = inspector.locator('.reach-action');
      await expect(reach).toBeInViewport({ ratio: 1 });
      expect(
        await reach.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.bottom - 2));
        }),
      ).toBe(true);
      await page.goto('/?release=at&lang=de&lens=population&tile=634_649');
      await inspector.locator('.inspector-head .metric-info').tap();
      const details = inspector.locator('.inspector-head .metric-more:not([hidden])');
      await expect(details).toBeVisible();
      await aboveDock(page, sheet);
      await expect(sheet).toHaveCSS('overflow-y', 'auto');
      for (const section of [
        inspector,
        inspector.locator('.inspector-head'),
        inspector.locator('.inspector-body'),
      ]) {
        await expect(section).toHaveCSS('overflow-y', 'visible');
      }
      for (const section of await details.locator(':scope > *').all()) {
        await section.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await expect(section).toBeInViewport({ ratio: 1 });
      }
      await sheet.press('End');
      await expect
        .poll(() => sheet.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
        .toBeLessThanOrEqual(1);
      await expect(inspector.locator('.metric-group > summary').last()).toBeInViewport({
        ratio: 1,
      });
      await expect(inspector.locator('.inspector-end')).toBeInViewport();
      await aboveDock(page, sheet);
    });
    test('header and legend names remain whole, including the last lens on reopen', async ({
      page,
    }) => {
      await page.goto('/?release=at&lang=de&benchmark&lens=population&view=4793350,2808400,40');
      await wholeWord(page.locator('.header-location'), 'Niederösterreich');
      await page.goto('/?release=at&lang=de&lens=yields&view=4646000,2802200,57');
      await page.locator('.legend-heading').tap();
      const legend = page.locator('.legend-sheet');
      const residents = legend.locator('.sign-label').filter({ hasText: 'Einwohnerzahl' }).first();
      await wholeWord(residents, 'Einwohnerzahl');
      await legend.locator('.legend-close').tap();
      const menu = page.locator('#lens-menu');
      const trigger = page.locator('.lens-menu-trigger');
      await trigger.tap();
      const last = menu.locator('.lens-menu-groups button').last();
      const label = (await last.innerText()).trim();
      await last.tap();
      await expect(trigger.locator('.lens-menu-short')).toHaveText(label);
      await trigger.tap();
      const active = menu.getByRole('button', { name: label, exact: true });
      await expect
        .poll(() =>
          active.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          }),
        )
        .toBe(true);
    });

    test('unmatched searches retain their query and reset from the empty state', async ({
      page,
    }) => {
      await page.goto('/?release=at&lang=de');
      for (const [trigger, panel, row] of [
        ['Explorer', '#atlas-explorer', '.row.entry'],
        ['Städte', 'app-cities-index dialog', '.city-row'],
      ]) {
        await page.getByRole('button', { name: trigger, exact: true }).tap();
        const container = page.locator(panel);
        const field = container.getByRole('searchbox');
        await expect(container.locator(row).first()).toBeVisible();
        const query = 'zzzz-keine-gemeinde';
        await field.fill(query);
        await expect(container.locator('.filter-empty')).toContainText(query);
        await fitsWidth(field);
        expect(await field.evaluate((el: HTMLInputElement) => el.scrollLeft)).toBe(0);
        await container.getByRole('button', { name: 'Filter zurücksetzen', exact: true }).tap();
        await expect(field).toBeFocused();
        await expect(field).toHaveValue('');
        await expect(container.locator(row).first()).toBeVisible();
        await container.locator('button.close').tap();
      }
    });
    test('municipality profile titles keep whole words', async ({ page }) => {
      const units = JSON.parse(readFileSync(unitsFile, 'utf8'));
      for (const name of ['Graz', 'Kitzbühel']) {
        await page.goto('/?release=at&lang=de&city=' + units.id[units.name.indexOf(name)]);
        const title = page.locator('.city-head h2');
        await wholeWord(title, name);
        await fitsWidth(page.locator('.city-head'));
      }
    });
  });
}

test.describe('Phone map framing at 390px', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  test('refits after dismissal and respects manual movement inside a tile sheet', async ({
    page,
  }) => {
    test.skip(!existsSync(unitsFile), 'Uses the installed Austrian geography');
    const view = () => page.evaluate(() => window.__atlas?.view);
    const settled = () =>
      expect.poll(() => page.evaluate(() => window.__atlas?.labelIdle)).toBe(true);
    const dismissTour = page.getByRole('button', { name: 'Explore freely' });
    await page.goto('/?lang=en');
    await expect(dismissTour).toBeVisible();
    await settled();
    const tourView = await view();
    await dismissTour.tap();
    await expect(dismissTour).toHaveCount(0);
    await expect.poll(view).not.toEqual(tourView);
    await settled();
    const freeView = await view();
    await page.goto('/?lang=en');
    await settled();
    await expect.poll(view).toEqual(freeView);

    const sheet = page.locator('#atlas-inspector');
    const close = sheet.getByRole('button', { name: 'Close tile inspector' });
    const map = page.getByRole('region', { name: 'Map', exact: true });
    const openTile = async () => {
      await map.press('ArrowRight');
      await expect(close).toBeVisible();
    };
    await openTile();
    const selected = await page.evaluate(() => window.__atlas!.selected!);
    const point = center(...(selected.split('_').map(Number) as [number, number]));
    await expect
      .poll(() =>
        page.evaluate(
          ({ point: [x, y], width }) => {
            const { view, viewport } = window.__atlas!;
            const cx = viewport.width / 2 + ((x - view!.x) * view!.zoom) / width;
            const cy = viewport.height / 2 - ((y - view!.y) * view!.zoom) / width;
            const tools = document.querySelector('.map-tools')!.getBoundingClientRect();
            const sheet = document.querySelector('#atlas-inspector')!.getBoundingClientRect();
            return cx > 0 && cx < viewport.width && cy > tools.bottom && cy < sheet.top;
          },
          { point, width: WIDTH },
        ),
      )
      .toBe(true);
    expect(await view()).not.toEqual(freeView);
    await close.tap();
    await expect(sheet).toHaveCount(0);
    await settled();
    await expect.poll(view).toEqual(freeView);

    await openTile();
    const beforeZoom = await view();
    await page.locator('.map-tools button').first().tap();
    await expect.poll(view).not.toEqual(beforeZoom);
    const zoomed = await view();
    await close.tap();
    await expect(sheet).toHaveCount(0);
    await settled();
    await expect.poll(view).toEqual(zoomed);

    await page.goto('/?lang=en&demo');
    const endPresentation = page.getByRole('button', { name: 'End presentation' });
    await expect(endPresentation).toBeVisible();
    await settled();
    const immediateZoom = await endPresentation.evaluate((button: HTMLButtonElement) => {
      button.click();
      const zoom = window.__atlas!.view!.zoom;
      document.querySelector<HTMLButtonElement>('.map-tools button')!.click();
      return zoom * 1.28;
    });
    await expect(endPresentation).toHaveCount(0);
    await settled();
    await expect.poll(async () => (await view())?.zoom).toBeCloseTo(immediateZoom, 9);
  });
});
