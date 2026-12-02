import { setHeaderLanguage } from './masthead';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import { chooseLens, openLayers } from './legend';

const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const installed = existsSync(aliases)
  ? (JSON.parse(readFileSync(aliases, 'utf8')) as Record<string, string | undefined>)
  : {};
const current = installed['at'] ?? '';
const shaped = existsSync(new URL(`${current}/features/lake-shapes.json`, releases));
const earlier = 'at-2026.11+rules-0.4.0';
const graz = 'AT:gem:2026:60101';
const output = process.env['ATLAS_UX_B_SCREEN_DIR'];

test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
test.skip(!current, 'Requires the installed Austria release');

function query(page: Page, key: string) {
  return new URL(page.url()).searchParams.get(key);
}

async function ready(page: Page, id = current) {
  await expect
    .poll(() => page.evaluate(() => window.__atlas))
    .toMatchObject({ ready: true, releaseId: id });
}

async function screen(page: Page, filename: string) {
  if (!output) return;
  await expect
    .poll(() => page.evaluate(() => window.__atlas?.lineIdle && window.__atlas?.labelIdle))
    .toBe(true);
  await page.screenshot({ path: join(output, filename + '.png'), scale: 'css' });
}

function explorer(page: Page) {
  return page.getByRole('region', { name: 'Explorer', exact: true });
}

function explorerButton(page: Page) {
  return page.getByRole('button', { name: 'Explorer', exact: true });
}

function city(page: Page, name: string) {
  return page.locator('.city-drawer').getByRole('heading', { name, exact: true });
}

async function searchPlace(page: Page, term: string, option: RegExp) {
  await page.getByRole('combobox', { name: 'Search places' }).fill(term);
  await page.getByRole('option', { name: option }).click();
}

test('the phone Explorer takes over the City View sheet and keeps the current row selected', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?explorer=municipality&filter=Linz&scatter=1&city=' + encodeURIComponent(graz));
  await ready(page);
  const button = explorerButton(page);
  const panel = explorer(page);
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(city(page, 'Graz')).toBeHidden();
  await panel.getByRole('button', { name: 'Close Explorer' }).click();
  await expect(city(page, 'Graz')).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(panel).toBeHidden();
  await setHeaderLanguage(page, 'de');
  await screen(page, 'phone-city');
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(panel).toBeVisible();
  await expect(city(page, 'Graz')).toBeHidden();
  await expect(panel.getByRole('searchbox')).toHaveValue('Linz');
  await expect(
    panel.getByRole('button', { name: 'Auf der Karte zeigen · Graz', exact: true }),
  ).toHaveAccessibleDescription('Auf der Karte');
  await screen(page, 'phone-explorer-selected');
  await button.click();
  await expect(city(page, 'Graz')).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
});

test('place and lens-group visits push while pan, zoom, hover and filter typing replace', async ({
  page,
}) => {
  await page.goto('/');
  await ready(page);
  const entries = () => page.evaluate(() => history.length);
  const view = () => page.evaluate(() => window.__atlas?.view);
  const start = await entries();
  await explorerButton(page).click();
  const filter = explorer(page).getByRole('searchbox');
  await filter.fill('Gra');
  await filter.press('z');
  await expect.poll(() => query(page, 'filter')).toBe('Graz');
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  const canvas = page.locator('.map-space');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.63, box.y + box.height * 0.36);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.51, box.y + box.height * 0.44, { steps: 6 });
  await page.mouse.up();
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.4);
  await expect
    .poll(async () => {
      const camera = await view();
      const [x, y, zoom] = (query(page, 'view') ?? '').split(',').map(Number);
      return (
        !!camera &&
        Math.abs(x - camera.x) < 0.1 &&
        Math.abs(y - camera.y) < 0.1 &&
        Math.abs(zoom - camera.zoom) < 0.000001
      );
    })
    .toBe(true);
  expect(await entries()).toBe(start);

  await searchPlace(page, 'Graz', /^Graz · Municipality/);
  await expect(city(page, 'Graz')).toBeVisible();
  expect(await entries()).toBe(start + 1);
  // Read the view captured when leaving the entry, including any remaining inertial pan.
  const previousView = await page.evaluate(() => {
    const previous = navigation.entries()[navigation.currentEntry!.index - 1];
    return new URL(previous.url!).searchParams.get('view')!;
  });
  const [mapX, mapY, mapZoom] = previousView.split(',').map(Number);

  await searchPlace(page, 'Graz-Umgebung', /^Graz-Umgebung · District/);
  await expect(page.getByRole('complementary', { name: 'Graz-Umgebung' })).toBeVisible();
  expect(await entries()).toBe(start + 2);

  await searchPlace(page, 'Styria', /^Steiermark.*State/);
  await expect(page.getByRole('complementary', { name: 'Styria' })).toBeVisible();
  expect(await entries()).toBe(start + 3);

  await chooseLens(page, 'Population');
  expect(await entries()).toBe(start + 4);

  await page.getByRole('button', { name: 'Wonders', exact: true }).click();
  const wonders = page.getByRole('dialog', { name: 'Wonders' });
  await wonders.getByRole('searchbox').fill('Großglockner');
  await wonders
    .getByRole('button', { name: /^Grossglockner / })
    .first()
    .click();
  await expect(page.getByRole('complementary', { name: 'Tile inspector' })).toBeVisible();
  expect(await entries()).toBe(start + 5);

  await page.goBack();
  await expect(page.getByRole('complementary', { name: 'Styria' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('population');
  await page.goBack();
  await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('terrain');
  await page.goBack();
  await expect(page.getByRole('complementary', { name: 'Graz-Umgebung' })).toBeVisible();
  await page.goBack();
  await expect(city(page, 'Graz')).toBeVisible();
  await page.goBack();
  await expect(city(page, 'Graz')).toBeHidden();
  await expect(filter).toHaveValue('Graz');
  await expect.poll(async () => (await view())?.zoom).toBeCloseTo(mapZoom, 4);
  await expect.poll(async () => (await view())?.x).toBeCloseTo(mapX, 0);
  await expect.poll(async () => (await view())?.y).toBeCloseTo(mapY, 0);
  await page.goForward();
  await expect(city(page, 'Graz')).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('complementary', { name: 'Graz-Umgebung' })).toBeVisible();
  expect(await entries()).toBe(start + 5);
});

test('reopening Explorer keeps the analysis and Reset clears it in either language', async ({
  page,
}) => {
  const settings = new URLSearchParams({
    explorer: 'municipality',
    filter: 'Graz',
    parent: 'AT:state:2026:6',
    columns: 'economyWork',
    sort: 'gdp.total',
    desc: '1',
    scatter: '1',
    x: 'gdp.total',
    y: 'pop.total',
    logX: '1',
    logY: '1',
    brush: '1,50000,1,400000',
  });
  await page.goto('/?' + settings);
  await ready(page);
  const panel = explorer(page);
  await expect(panel.getByRole('button', { name: 'Clear selection' })).toBeVisible();
  await explorerButton(page).click();
  await expect(panel).toBeHidden();
  await expect.poll(() => query(page, 'brush')).toBeNull();
  await explorerButton(page).click();
  await expect(panel.getByRole('button', { name: 'Clear selection' })).toBeVisible();
  for (const [key, value] of settings) await expect.poll(() => query(page, key)).toBe(value);
  await expect(panel.locator('[data-set=economyWork]')).toHaveAttribute('aria-pressed', 'true');
  await screen(page, 'explorer-analysis-restored');
  const level = panel.getByRole('combobox', { name: 'Administrative level' });
  await level.selectOption('district');
  await expect(level).toHaveValue('district');
  await explorerButton(page).click();
  await explorerButton(page).click();
  await expect(level).toHaveValue('district');
  await setHeaderLanguage(page, 'de');
  await panel.getByRole('button', { name: 'Zurücksetzen', exact: true }).click();
  await expect(level).toHaveCount(0);
  await expect(panel.getByRole('combobox', { name: 'Verwaltungsebene' })).toHaveValue(
    'municipality',
  );
  await expect(panel.getByRole('searchbox')).toHaveValue('');
  await expect(panel.locator('[data-set=overview]')).toHaveAttribute('aria-pressed', 'true');
  for (const key of ['filter', 'parent', 'columns', 'sort', 'desc', 'scatter', 'brush']) {
    await expect.poll(() => query(page, key)).toBeNull();
  }
});

test('Cities searches beyond the current shortlist and makes each result actionable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await ready(page);
  await setHeaderLanguage(page, 'de');
  const cities = page.getByRole('button', { name: 'Städte', exact: true });
  const placeSearch = page.locator('.search-trigger');
  await expect(placeSearch).toBeVisible();
  await cities.click();
  const index = page.getByRole('dialog', { name: 'Städte' });
  const filter = index.getByRole('combobox', { name: 'Gemeinden filtern' });
  const search = index.getByRole('searchbox', { name: 'Gemeindename' });
  await expect(placeSearch).toBeDisabled();
  await expect(search).toBeFocused();
  await expect(search).toHaveAccessibleDescription(/Suche in allen [\d.]+ Gemeinden/u);
  await expect(filter).toHaveValue('cities');
  await filter.selectOption('population');
  await expect(index.getByRole('button', { name: /^Hallstatt / })).toHaveCount(0);
  await screen(page, 'phone-cities-browse');
  await search.fill('hallstatt');
  await expect(filter).toHaveValue('all');
  await expect(filter).toBeDisabled();
  await expect(index.getByRole('status')).toContainText('Filter pausiert');
  await search.fill('');
  await expect(filter).toHaveValue('population');
  await expect(filter).toBeEnabled();
  await search.fill('hallstatt');
  const row = index.getByRole('button', { name: /^Hallstatt Marktgemeinde Oberösterreich/ });
  const onMap = index.getByRole('button', {
    name: 'Auf der Karte zeigen · Hallstatt',
    exact: true,
  });
  await expect(onMap).toBeVisible();
  await expect(onMap).toHaveCSS('height', '44px');
  await screen(page, 'phone-cities-hallstatt');
  await row.click();
  await expect(city(page, 'Hallstatt')).toBeVisible();
  const tile = await page.evaluate(() => window.__atlas?.selected);
  expect(tile).toBeTruthy();
  await expect(placeSearch).toBeVisible();

  await cities.click();
  await search.fill('Hallstatt');
  await onMap.click();
  await expect(index).toBeHidden();
  await expect(city(page, 'Hallstatt')).toBeHidden();
  const inspector = page.getByRole('complementary', { name: 'Felddetails' });
  // Focus lands in the inspector; with the sticky header (SIDEBAR/POLISH-B) it moves on to the scrollable body.
  await expect(inspector.locator('.inspector-body')).toBeFocused();
  const admin = inspector.locator('#inspector-municipality');
  await expect(admin.locator('.tile-admin-status')).toHaveText('Marktgemeinde');
  await expect(admin.locator('[title="Bezirk"]')).toHaveText('Gmunden');
  await expect(admin.locator('[title="Bundesland"]')).toHaveText('Oberösterreich');
  await expect(inspector.locator('.tile-majority')).toHaveText(
    'Größter Gemeindeanteil im Kartenfeld: Obertraun',
  );
  expect(await page.evaluate(() => window.__atlas?.selected)).toBe(tile);
  expect(query(page, 'city')).toBeNull();

  await page.setViewportSize({ width: 1440, height: 900 });
  await cities.click();
  const first = index.locator('.city-row').filter({ hasText: 'Wien' }).first();
  const background = () => first.evaluate((button) => getComputedStyle(button).backgroundColor);
  const resting = await background();
  await first.hover();
  await expect.poll(background).not.toBe(resting);
  await screen(page, 'desktop-cities-hover');
  await page.keyboard.press('Escape');
  await expect(cities).toBeFocused();
});

test('Share restores every layer and the chosen Explorer columns on a fresh context', async ({
  page,
  browser,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await ready(page);
  const layers = await openLayers(page);
  const toggle = (name: string) => layers.getByRole('checkbox', { name, exact: true });
  await expect(toggle('State borders')).not.toBeChecked();
  await expect(toggle('Wonders on the map')).toBeChecked();
  await expect(toggle('Relief')).toBeChecked();
  await layers.getByRole('button', { name: 'Light · Match the map' }).click();
  await layers.getByRole('button', { name: 'Evening sun', exact: true }).click();
  const shareable = ['State borders', 'Tile crossings (corridors)', 'World Heritage markers'];
  if (!shaped) shareable.push('Lake markers');
  for (const name of shareable) {
    await toggle(name).check();
    await expect(toggle(name)).toBeEnabled();
  }
  await toggle('Wonders on the map').uncheck();
  await toggle('Relief').uncheck();
  await page.keyboard.press('Escape');
  await explorerButton(page).click();
  await explorer(page).locator('[data-set=heritageTourism]').click();
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.locator('.share-toast')).toHaveText(/copied/i);
  const shared = await page.evaluate(() => navigator.clipboard.readText());
  const params = new URL(shared).searchParams;
  expect(Object.fromEntries(params)).toMatchObject({
    release: current,
    columns: 'heritageTourism',
    borders: '1',
    corridors: '1',
    wonders: '0',
    relief: '0',
    light: 'evening',
    unesco: '1',
    ...(!shaped && { lakes: '1' }),
  });
  const recipient = await browser.newPage();
  try {
    await recipient.goto(shared);
    await ready(recipient);
    const recipientLayers = await openLayers(recipient);
    const restored = (name: string) => recipientLayers.getByRole('checkbox', { name, exact: true });
    for (const name of shareable) {
      await expect(restored(name)).toBeEnabled();
      await expect(restored(name)).toBeChecked();
    }
    await expect(restored('Wonders on the map')).not.toBeChecked();
    await expect(restored('Relief')).not.toBeChecked();
    await expect(explorer(recipient).locator('[data-set=heritageTourism]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await restored('Relief').check();
    await expect(
      recipientLayers.getByRole('button', { name: 'Light · Evening sun' }),
    ).toBeVisible();
    await screen(recipient, 'shared-layers-and-columns');
  } finally {
    await recipient.close();
  }
});

test('the local edition archive opens an earlier edition and preserves its view when switching back', async ({
  page,
}) => {
  test.skip(
    !existsSync(new URL(earlier + '/manifest.json', releases)),
    'Requires the previous Austria edition',
  );
  const en: typeof import('../src/assets/i18n/en.json') = JSON.parse(
    readFileSync(new URL('../src/assets/i18n/en.json', import.meta.url), 'utf8'),
  );
  const currentEdition = installed.at!;
  await page.goto('/');
  await ready(page, currentEdition);
  const releaseDetails = page.getByRole('button', { name: en.releaseDetails });
  await expect(releaseDetails).toBeVisible();
  await expect(page.locator('.edition-notice')).toHaveCount(0);
  await screen(page, 'local-header');
  await page.getByRole('button', { name: en.about, exact: true }).click();
  const about = page.getByRole('dialog', { name: en.about, exact: true });
  const edition = about.getByRole('region', { name: en.edition, exact: true });
  await expect(edition).toContainText(currentEdition);
  const archive = edition.getByText(en.earlierEditions, { exact: true });
  const details = edition
    .locator('details')
    .filter({ has: page.getByText(en.earlierEditions, { exact: true }) });
  await expect(details).not.toHaveAttribute('open', '');
  await archive.click();
  await expect(details).toHaveAttribute('open', '');
  const links = await details.getByRole('link').all();
  const ids = await Promise.all(
    links.map(async (link) =>
      new URL((await link.getAttribute('href'))!).searchParams.get('release'),
    ),
  );
  expect(ids).toContain(earlier);
  expect(ids).not.toContain(currentEdition);
  expect(ids.every((id) => id && !/^(fixture|test|mock|stress)/i.test(id))).toBe(true);
  await screen(page, 'local-about-editions');
  await page.goto(
    '/?release=' +
      encodeURIComponent(earlier) +
      '&city=' +
      encodeURIComponent(graz) +
      '&lens=population',
  );
  await ready(page, earlier);
  await expect(city(page, 'Graz')).toBeVisible();
  const notice = page.locator('.edition-notice');
  await expect(notice).toContainText(earlier);
  await screen(page, 'local-earlier-edition');
  await notice.getByRole('link', { name: 'Switch to the current edition' }).click();
  await ready(page, currentEdition);
  await expect(city(page, 'Graz')).toBeVisible();
  expect(query(page, 'lens')).toBe('population');
  await expect(notice).toHaveCount(0);
  await page.goto('/?dev=1');
  await ready(page, currentEdition);
  await releaseDetails.click();
  const picker = page.getByRole('combobox', { name: en.changeEdition, exact: true });
  await expect(picker).toHaveValue('');
  await expect(picker.locator('option[value="' + earlier + '"]')).toHaveCount(1);
});

test('Back and Forward restore the map view but keep the chosen language for Share', async ({
  page,
  context,
}) => {
  // Owner decision 2026-12-02: the language is a preference. History restores the map view, not an older language.
  test.skip(!current, 'Requires the published Austria release');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/?release=at&lang=en');
  await ready(page);
  await searchPlace(page, 'Graz', /^Graz · Municipality/);
  await expect.poll(() => query(page, 'city')).toBe(graz);
  await page.getByRole('button', { name: 'DE · Deutsch' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');

  await page.evaluate(() => history.back());
  await expect.poll(() => query(page, 'city')).toBeNull();
  await expect.poll(() => query(page, 'lang')).toBe('de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  const share = page.getByRole('button', { name: 'Teilen', exact: true });
  await share.click();
  await expect
    .poll(async () =>
      new URL(await page.evaluate(() => navigator.clipboard.readText())).searchParams.get('lang'),
    )
    .toBe('de');

  await page.evaluate(() => history.forward());
  await expect.poll(() => query(page, 'city')).toBe(graz);
  await expect.poll(() => query(page, 'lang')).toBe('de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
});
