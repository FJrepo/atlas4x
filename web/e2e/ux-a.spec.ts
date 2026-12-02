import { openHeaderOptions, openPhoneSearch, setHeaderLanguage } from './masthead';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import { chooseLens } from './legend';

const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const at = existsSync(aliases) ? (JSON.parse(readFileSync(aliases, 'utf8')).at as string) : null;
const hasAustria = at && existsSync(new URL(`${at}/explorer/district/units.json`, releases));
const capture = process.env['ATLAS_UX_A_SCREEN_DIR'];

test.skip(!hasAustria, 'Requires the published Austria release');
test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });

async function ready(page: Page) {
  await expect
    .poll(() => page.evaluate(() => window.__atlas))
    .toMatchObject({
      ready: true,
      releaseId: at,
    });
}

async function screen(page: Page, name: string) {
  if (!capture) return;
  await expect
    .poll(() => page.evaluate(() => window.__atlas?.lineIdle && window.__atlas.labelIdle))
    .toBe(true);
  await page.screenshot({ path: join(capture, name + '.png'), scale: 'css' });
}

async function townTarget(page: Page, name: string) {
  await expect
    .poll(() =>
      page.evaluate((town) => {
        const atlas = window.__atlas!;
        return atlas.labelIdle && atlas.visiblePlaceTargets.some((target) => target.name === town);
      }, name),
    )
    .toBe(true);
  return page.evaluate(
    (town) => window.__atlas!.visiblePlaceTargets.find((target) => target.name === town)!,
    name,
  );
}

test('bare URL shows the Austria map and the Graz wording opens Graz City View', async ({
  page,
}) => {
  await page.goto('/');
  await ready(page);
  await screen(page, 'start-page');
  await expect(page.locator('.map-message')).toHaveCount(0);

  const targets = [
    ['Graz', 'word'],
    ['Graz', 'badge'],
    ['Linz', 'dot'],
  ] as const;
  for (const [index, [name, part]] of targets.entries()) {
    if (index > 0) {
      // Each target is measured at the overview, before the previous drawer can affect layout.
      await page.goto('/');
      await ready(page);
    }
    const { text, dot } = await townTarget(page, name);
    expect(await page.evaluate((town) => window.__atlas!.visibleBanners.includes(town), name)).toBe(
      true,
    );
    const y = (text.top + text.bottom) / 2;
    const x = text.left + (text.right - text.left) * (part === 'word' ? 0.77 : 0.25);
    if (part === 'dot') await page.mouse.click(dot.x, dot.y);
    else await page.mouse.click(x, y);
    const city = page.getByRole('complementary', { name: 'Municipality profile' });
    await expect(city.getByRole('heading', { name, exact: true })).toBeVisible();
    if (name === 'Graz' && part === 'word') await screen(page, 'graz-banner-click');
  }
});

test.describe('phone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    locale: 'de-AT',
  });

  test('touching the Graz label opens the city', async ({ page }) => {
    await page.goto('/');
    await ready(page);
    const hint = page.getByRole('heading', { name: 'Wie weit sieht Wien?' });
    await expect(hint).toBeVisible();
    const { text } = await townTarget(page, 'Graz');
    await page.touchscreen.tap(
      text.left + (text.right - text.left) * 0.77,
      (text.top + text.bottom) / 2,
    );
    await expect(
      page
        .getByRole('complementary', { name: 'Gemeindeprofil' })
        .getByRole('heading', { name: 'Graz', exact: true }),
    ).toBeVisible();
    await expect(hint).toBeHidden();
  });

  test('separates selected language from theme and shows unchecked layers as active controls', async ({
    page,
  }) => {
    await page.goto('/');
    await ready(page);
    await openHeaderOptions(page);
    const german = page.getByRole('button', { name: 'DE · Deutsch' });
    const theme = page.getByRole('button', { name: 'Helle Karte' });
    await expect(german).toHaveAttribute('aria-pressed', 'true');
    await expect(theme).toHaveAttribute('title', 'Helle Karte');
    await expect(german).not.toHaveCSS(
      'background-color',
      await theme.evaluate((button) => getComputedStyle(button).backgroundColor),
    );
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Ebenen', exact: true }).tap();
    const stateBorders = page.getByRole('checkbox', { name: 'Landesgrenzen' });
    await expect(stateBorders).not.toBeChecked();
    await expect(stateBorders).toBeEnabled();
    await expect(stateBorders).toHaveCSS('appearance', 'none');
    await stateBorders.check();
    await expect(stateBorders).toBeChecked();
  });

  test('population is visible without a hover on the phone', async ({ page }) => {
    await page.goto('/?tile=631_648&lens=population');
    const value = page.locator('.active-lens-reading');
    await expect(value).toContainText('≈ 6.077 Personen in diesem Kartenfeld');
    await screen(page, 'population-phone');
  });
});

test.describe('German desktop', () => {
  test.use({ locale: 'de-AT' });

  test('the inspector follows the active continuous, categorical and yield lenses', async ({
    page,
  }) => {
    await page.goto('/?tile=631_648&lens=population');
    const value = page.locator('.inspector-head .active-lens-reading');
    await expect(value).toContainText('≈ 6.077 Personen in diesem Kartenfeld');
    await screen(page, 'population-desktop');
    await chooseLens(page, 'Gelände');
    await expect(value).toContainText('Gelände');
    await expect(value.locator('strong')).toHaveText('Hügelland');
    await chooseLens(page, 'Nahrung');
    await expect(value.locator('strong')).toHaveText('1 Ertragspunkt');
    await expect(value.locator('app-yield-icon')).toBeVisible();
    await chooseLens(page, 'Erträge gesamt');
    await expect(value).toContainText('Erträge gesamt');
    await expect(value.locator('strong')).toHaveText(/\d+ Ertragspunkte/u);
  });

  test('choosing Graz-Umgebung in Explorer shows the district totals before offering a hex', async ({
    page,
  }) => {
    await page.goto('/');
    await ready(page);
    await page.getByRole('button', { name: 'Explorer', exact: true }).click();
    const explorer = page.getByRole('region', { name: 'Explorer', exact: true });
    await explorer.getByRole('combobox', { name: 'Verwaltungsebene' }).selectOption('district');
    await explorer.getByRole('searchbox', { name: 'Nach Namen filtern' }).fill('Graz-Umgebung');
    await explorer.getByRole('grid').getByText('Graz-Umgebung', { exact: true }).click();
    const area = page.getByRole('complementary', { name: 'Graz-Umgebung' });
    await expect(area.locator('.tile-admin')).toHaveText('Bezirk');
    const releaseFolder = new URL(`${at}/explorer/district/`, releases);
    const units = JSON.parse(readFileSync(new URL('units.json', releaseFolder), 'utf8'));
    const pop = JSON.parse(readFileSync(new URL('pop.total.json', releaseFolder), 'utf8'));
    const people = Number(pop.values[units.name.indexOf('Graz-Umgebung')]).toLocaleString('de', {
      maximumFractionDigits: 0,
    });
    await expect(area.locator('dd').first()).toContainText(`${people} Personen`);
    await expect(page.getByRole('complementary', { name: 'Felddetails' })).toHaveCount(0);
    const { q, r } = JSON.parse(readFileSync(new URL(`${at}/tiles/index.json`, releases), 'utf8'));
    const tile = units.labelTile[units.name.indexOf('Graz-Umgebung')];
    const key = `${q[tile]}_${r[tile]}`;
    const inspect = area.getByRole('button', {
      name: `Kartenfeld ${key} untersuchen`,
      exact: true,
    });
    await expect(inspect).toBeInViewport({ ratio: 1 });
    await screen(page, 'graz-umgebung');
    await inspect.click();
    await expect.poll(() => page.evaluate(() => window.__atlas?.selected)).toBe(key);
    await expect(area).toHaveCount(0);
    await expect(page.getByRole('complementary', { name: 'Felddetails' })).toBeVisible();
  });
});

test('English exonyms find the city, state and published water or heritage features', async ({
  page,
}) => {
  await page.goto('/');
  await ready(page);
  const search = page.getByRole('combobox', { name: 'Search places' });
  await search.fill('Vienna');
  const list = page.getByRole('listbox', { name: 'Search places' });
  const vienna = page.getByRole('option', { name: /^Wien \(Vienna\) · State/u });
  await expect(vienna).toBeVisible();
  await expect(list.getByRole('option', { name: /^Wien \(Vienna\) · Region/u })).toBeVisible();
  await expect(
    page.getByRole('option', { name: /^Wien \(Vienna\) · Municipality/u }),
  ).toBeVisible();
  expect((await list.boundingBox())!.width).toBeGreaterThanOrEqual(358);
  const longTitle = list.locator('.result-title').filter({ hasText: 'Historic Centre of Vienna' });
  await expect(longTitle.locator('.result-name')).toHaveCSS('-webkit-line-clamp', '2');
  await expect(longTitle).toHaveAttribute('title', /Historic Centre of Vienna.* · Site/u);
  await screen(page, 'vienna-search');
  await vienna.click();
  const area = page.getByRole('complementary', { name: 'Vienna' });
  await expect(area.locator('.tile-admin')).toHaveText('State');
  await expect(area.locator('dd').first()).toContainText(/2,\d{3},\d{3} people/u);
  await search.fill('Lower Austria');
  await expect(
    page.getByRole('option', { name: /^Niederösterreich \(Lower Austria\) · State/u }),
  ).toBeVisible();
  await search.fill('Lake Constance');
  await expect(page.getByRole('option', { name: /^Bodensee \(Lake Constance\)/u })).toBeVisible();
  await search.fill('Danube');
  await expect(page.getByRole('option', { name: /Danube Limes/u })).toBeVisible();

  await search.fill('Liezen');
  for (const level of ['Municipality', 'District', 'Region']) {
    await expect(
      list.getByRole('option', { name: new RegExp('^Liezen · ' + level) }),
    ).toBeVisible();
  }
});

test('German site names wrap below the first line while keeping the result type visible', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await ready(page);
  await setHeaderLanguage(page, 'de');
  await openPhoneSearch(page);
  await page.getByRole('combobox', { name: 'Orte suchen' }).fill('Vienna');
  const title = page
    .getByRole('option', { name: /Historisches Zentrum von Wien/u })
    .locator('.result-title');
  const name = title.locator('.result-name');
  await expect(name).toBeVisible();
  await title.scrollIntoViewIfNeeded();
  await expect(title.locator('.result-level')).toBeInViewport({ ratio: 1 });
  expect(await name.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(25);
  await expect(title).toHaveAttribute('title', /Historisches Zentrum von Wien/u);
});

test('first-visit orientation can be dismissed and stays dismissed on reload', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  const hint = page.getByRole('heading', { name: 'How far can Vienna see?' });
  await expect(hint).toBeVisible();
  await page.getByRole('button', { name: 'Explore freely' }).click();
  await expect(hint).toBeHidden();
  await page.reload();
  await ready(page);
  await expect(hint).toBeHidden();
});

test('focusing search with the keyboard shortcut clears the start hint', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  const hint = page.getByRole('heading', { name: 'How far can Vienna see?' });
  await expect(hint).toBeVisible();
  await page.keyboard.press('/');
  await expect(page.getByRole('combobox', { name: 'Search places' })).toBeFocused();
  await expect(hint).toBeHidden();
});
