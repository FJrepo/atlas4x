import { openHeaderOptions } from './masthead';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';

const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const edition = existsSync(aliases) ? (JSON.parse(readFileSync(aliases, 'utf8')).at as string) : '';
const graz = 'AT:gem:2026:60101';

test.skip(
  !edition || !existsSync(new URL(`${edition}/features/lakes.json`, releases)),
  'Requires the installed Austria rules release',
);
test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });

const explorer = (page: Page) => page.getByRole('region', { name: 'Explorer', exact: true });
const profile = (page: Page) =>
  page.getByRole('complementary', { name: 'Municipality profile', exact: true });
const inspector = (page: Page) => page.getByRole('complementary', { name: 'Tile inspector' });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const param = (page: Page, key: string) => new URL(page.url()).searchParams.get(key);

async function open(page: Page, params: Record<string, string> = {}) {
  await page.goto('/?' + new URLSearchParams({ release: 'at', lang: 'en', ...params }));
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
}

async function capture(page: Page, name: string) {
  const directory = process.env['ATLAS_FIX_UX_SCREEN_DIR'];
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `${name}.png`) });
}

test('01 · a selected city pin names Vaduz on the shared hex', async ({ page }) => {
  await open(page);
  await page.getByRole('combobox', { name: 'Search places' }).fill('Vaduz');
  await page.getByRole('option', { name: /Vaduz · Municipality/ }).click();
  await expect(profile(page).getByRole('heading', { name: 'Vaduz', exact: true })).toBeVisible();
  const tag = () =>
    page.locator('app-root').evaluate((element) => {
      // The selected pin is a Pixi texture on the canvas. Read the renderer's live text.
      const debug = window as Window & {
        ng: {
          getComponent(element: Element): {
            map: { renderer: { overlays: { tagText: { text: string } } } };
          };
        };
      };
      return debug.ng.getComponent(element).map.renderer.overlays.tagText.text;
    });
  await capture(page, '01-vaduz');
  await expect.poll(tag).toBe('Vaduz');
});

test('02 · Cities and Explorer share Vienna aliases and rank exact Hallstatt first', async ({
  page,
}) => {
  await open(page);
  await page.getByRole('combobox', { name: 'Search places' }).fill('Vienna');
  await expect(page.getByRole('option', { name: /^Wien \(Vienna\) · Municipality/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await button(page, 'Cities').click();
  const directory = page.getByRole('dialog', { name: 'Cities' });
  const citySearch = directory.getByRole('searchbox', { name: 'Municipality name' });
  await citySearch.fill('Vienna');
  await expect(directory.getByRole('status')).toContainText('Search all');
  await capture(page, '02-cities-vienna');
  await expect.soft(directory.locator('.city-row').first()).toContainText('Wien (Vienna)');
  await citySearch.fill('Hallstatt');
  await expect.soft(directory.locator('.city-row strong').first()).toHaveText('Hallstatt');
  await capture(page, '02-cities-hallstatt');
  await citySearch.fill('Galtur');
  await expect(directory.locator('.city-row').first()).toContainText('Galtür');
  await directory.getByRole('button', { name: 'Close Cities' }).click();

  await button(page, 'Explorer').click();
  const filter = explorer(page).getByRole('searchbox', { name: 'Filter by name' });
  await filter.fill('Vienna');
  await expect(explorer(page).locator('.result')).toContainText(/municipalit/i);
  await capture(page, '02-explorer-vienna');
  await expect.soft(explorer(page).locator('.row.entry').first()).toContainText('Wien (Vienna)');
  await filter.fill('Hallstatt');
  await expect.soft(explorer(page).locator('.row.entry .name').first()).toHaveText('Hallstatt');
});

test('03 · pointer-picked hexes support Back and Forward without duplicate entries', async ({
  page,
}) => {
  await open(page);
  await button(page, 'Population').click();
  await page.mouse.click(722, 501);
  await expect(inspector(page)).toBeVisible();
  const first = param(page, 'tile');
  expect(first).toBeTruthy();
  const previousLength = await page.evaluate(() => history.length);
  await page.mouse.click(615, 529);
  await expect.poll(() => param(page, 'tile')).not.toBe(first);
  const second = param(page, 'tile');
  expect(second).toBeTruthy();
  await capture(page, '03-second-hex');
  const length = await page.evaluate(() => history.length);
  await page.mouse.move(700, 275);
  await page.mouse.down();
  await page.mouse.move(740, 275, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => param(page, 'tile')).toBe(second);
  expect(await page.evaluate(() => history.length)).toBe(length);
  await page.goBack();
  await capture(page, '03-after-back');
  await expect.soft.poll(() => param(page, 'tile')).toBe(first);
  await expect.soft.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('population');
  expect.soft(length).toBe(previousLength + 1);
  await page.goForward();
  await expect.poll(() => param(page, 'tile')).toBe(second);
});

test('05 · current municipal yields explain area weighting and rounding', async ({ page }) => {
  await open(page, { city: graz });
  const note = profile(page).locator('.city-yields-note').first();
  await note.scrollIntoViewIfNeeded();
  await capture(page, '05-area-weighted-yields');
  await expect(note).toContainText(/proportional to the area.*rounded after/i);
  await button(page, 'DE · Deutsch').click();
  await button(page, 'Ratgeber').click();
  await page.getByRole('combobox', { name: 'Gebiet' }).selectOption('AT');
  const guide = page.locator('.reading-help');
  await guide.getByText('Wie lesen?', { exact: true }).click();
  await expect(guide).toContainText(/entsprechend ihrem Flächenanteil.*Summe gerundet/);
});

test('08 · Show on the map reveals the municipality on desktop', async ({ page }) => {
  await showMunicipalityOnMap(page, '08-profile-map-desktop');
});

test('08 · Show on the map switches a short workspace to the map', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await open(page, { city: graz });
  await profile(page).getByRole('button', { name: 'Show on the map', exact: true }).click();
  await expect(page.locator('.map-space')).toBeVisible();
  await capture(page, '08-profile-map-landscape');
  await button(page, 'Show Tile inspector').click();
  await expect(inspector(page).getByRole('heading', { name: 'Graz', exact: true })).toBeVisible();
});

async function showMunicipalityOnMap(page: Page, screenshot: string) {
  await open(page, { city: graz });
  await expect(profile(page).getByRole('heading', { name: 'Graz', exact: true })).toBeVisible();
  await profile(page).getByRole('button', { name: 'Show on the map', exact: true }).click();
  await capture(page, screenshot);
  await expect(profile(page)).toBeHidden();
  await expect(inspector(page).getByRole('heading', { name: 'Graz', exact: true })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.__atlas?.explorerTiles.length))
    .toBeGreaterThan(1);
  await inspector(page)
    .getByRole('button', { name: /Graz .*profile/i })
    .click();
  await expect(profile(page).getByRole('heading', { name: 'Graz', exact: true })).toBeVisible();
}

test('09 · the scatter identifies its Austrian municipal median', async ({ page }) => {
  await open(page, { explorer: 'municipality', filter: 'Graz', scatter: '1' });
  await expect(page.locator('#scatter-note')).toContainText('9');
  await capture(page, '09-austrian-municipal-median');
  await expect(page.locator('#scatter-reference')).toContainText('Austrian municipal median');
  await page.getByText('Median values', { exact: true }).click();
  await expect(page.locator('.median-details p')).toContainText('1,838');
});

test('10 · the Galtür advisor finding opens its municipality profile', async ({ page }) => {
  await open(page, { lang: 'de' });
  await button(page, 'Ratgeber').click();
  await page.locator('.topic[data-advisor="work"] > summary').click();
  const finding = page
    .locator('.bubble[data-metric="unemployment.aest"]')
    .filter({ hasText: 'Galtür' });
  await expect(finding.getByRole('button', { name: 'Quellen', exact: true })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await capture(page, '10-advisor-galtuer');
  await finding.getByRole('button', { name: 'Gemeindeprofil Galtür öffnen' }).click();
  await expect(
    page.getByRole('complementary', { name: 'Gemeindeprofil' }).getByRole('heading', {
      name: 'Galtür',
      exact: true,
    }),
  ).toBeVisible();
  await button(page, 'Ratgeber').click();
  await expect(page.getByRole('combobox', { name: 'Gebiet', exact: true })).toHaveValue('AT');
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('04 · Explorer shows several complete rows and keeps a map preview', async ({ page }) => {
    await open(page);
    await button(page, 'Explorer').click();
    const rows = explorer(page).locator('.row.entry');
    await expect(rows.first()).toBeVisible();
    await capture(page, '04-phone-explorer');
    const complete = await explorer(page)
      .locator('.table-scroll')
      .evaluate((scroll) => {
        const bounds = scroll.getBoundingClientRect();
        return [...scroll.querySelectorAll('.row.entry')].filter((row) => {
          const { top, bottom } = row.getBoundingClientRect();
          return top >= bounds.top - 1 && bottom <= Math.min(bounds.bottom, innerHeight) + 1;
        }).length;
      });
    expect(complete).toBeGreaterThanOrEqual(4);
    expect((await page.locator('.map-space').boundingBox())!.height).toBeGreaterThan(100);
  });

  test('06 · Share and reopen preserve scatter colour and size', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await open(page, { explorer: 'municipality', filter: 'Graz', scatter: '1' });
    await button(page, 'Plot options').click();
    await page.getByRole('combobox', { name: 'Colour by', exact: true }).selectOption('status');
    await page.getByRole('checkbox', { name: 'Size by population' }).uncheck();
    await button(page, 'Plot options').click();
    await openHeaderOptions(page);
    await button(page, 'Share').click();
    await expect(page.locator('.share-toast')).toHaveText('Map link copied');
    const shared = await context.newPage();
    await shared.goto(await page.evaluate(() => navigator.clipboard.readText()));
    const verify = async (target: Page) => {
      await button(target, 'Plot options').click();
      await expect
        .soft(target.getByRole('combobox', { name: 'Colour by', exact: true }))
        .toHaveValue('status');
      await expect
        .soft(target.getByRole('checkbox', { name: 'Size by population' }))
        .not.toBeChecked();
      await button(target, 'Plot options').click();
    };
    await expect(shared.locator('#scatter-note')).toContainText('9');
    await capture(shared, '06-shared-plot');
    await verify(shared);
    await shared.close();
    await explorer(page)
      .getByRole('button', { name: /Close Explorer/ })
      .click();
    await button(page, 'Explorer').click();
    await verify(page);
  });

  test('07 · the highest summit opens and names Grossglockner on its tile', async ({ page }) => {
    await open(page);
    await button(page, 'Wonders').click();
    await page.getByRole('button', { name: /Highest summit.*Grossglockner/i }).click();
    await expect(inspector(page)).toBeVisible();
    await capture(page, '07-highest-summit');
    await expect(
      inspector(page).getByRole('heading', { name: 'Grossglockner', exact: true, level: 2 }),
    ).toBeVisible();
    await expect(inspector(page).locator('.inspector-head')).toContainText('3,798 m');
    await expect.poll(() => param(page, 'place')).toBe('site:highest-peak');
    await page.reload();
    await expect(
      inspector(page).getByRole('heading', { name: 'Grossglockner', exact: true, level: 2 }),
    ).toBeVisible();
  });

  test('08 · Show on the map reveals the municipality on phone', async ({ page }) => {
    await showMunicipalityOnMap(page, '08-profile-map-phone');
  });
});
