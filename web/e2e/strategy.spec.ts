import { openPhoneSearch, setHeaderLanguage } from './masthead';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import { center } from '../src/app/core/grid/grid';

const release = 'at';
const releases = new URL('../../data/releases/', import.meta.url);
const aliasesPath = new URL('aliases.json', releases);
const edition = existsSync(aliasesPath) ? JSON.parse(readFileSync(aliasesPath, 'utf8')).at : null;
const releaseDir = new URL(`${edition ?? 'missing'}/`, releases);
const tilePath = new URL('tiles/index.json', releaseDir);
const manifestPath = new URL('manifest.json', releaseDir);
const screens = process.env['ATLAS_STRAT_SCREEN_DIR'];
const installed = existsSync(manifestPath);

async function screenshot(page: Page, name: string) {
  if (screens) {
    await expect.poll(() => page.evaluate(() => window.__atlas?.labelIdle)).toBe(true);
    await page.screenshot({ path: join(screens, name + '.png'), scale: 'css' });
  }
}

async function openTile(page: Page, key: string, lens?: string, zoom = 32) {
  const [q, r] = key.split('_').map(Number);
  const [x, y] = center(q, r);
  const url = new URLSearchParams({ release, tile: key, view: [x, y, zoom].join(',') });
  if (lens) url.set('lens', lens);
  await page.goto('/?' + url);
  await expect.poll(() => page.evaluate(() => window.__atlas?.selected)).toBe(key);
  await expect.poll(() => page.evaluate(() => window.__atlas?.renderedFrames)).toBeGreaterThan(0);
}

async function chooseChokepoints(page: Page, label: string) {
  await page.locator('.lens-menu-trigger').click();
  await page.locator('#lens-menu').getByRole('button', { name: label, exact: true }).click();
  await expect(page.getByRole('region', { name: label, exact: true })).toBeVisible();
}

function tileIndex(key: string): number {
  const { q, r } = JSON.parse(readFileSync(tilePath, 'utf8')) as { q: number[]; r: number[] };
  return q.findIndex((value, i) => `${value}_${r[i]}` === key);
}

test('shows all ten Innsbruck reach bands, recolours in light, and clears back to terrain', async ({
  page,
}) => {
  test.skip(!installed, 'Install the published Austria rules release');
  const workerRequests: string[] = [];
  page.on('worker', (worker) => workerRequests.push(worker.url()));
  await openTile(page, '575_620', undefined, 17);
  // The open Terrain section reads passability. The movement graph still loads on demand.
  expect(
    await page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .some(({ name }) => name.includes('edges/corridors.json')),
    ),
  ).toBe(false);
  const workersBefore = workerRequests.length;
  await page.getByRole('button', { name: 'Movement range' }).click();
  const legend = page.getByRole('region', { name: 'Movement range', exact: true });
  await expect(legend).toContainText('Innsbruck');
  expect(workerRequests.length).toBeGreaterThan(workersBefore);
  await expect(legend).toContainText('1 turn = 3 movement points');
  await expect(legend).toContainText('Game rule, not travel time');
  await expect(legend.getByTitle('Reachable in 3 turns', { exact: true })).toBeVisible();
  await expect(
    legend.getByRole('list', { name: 'Reachable tiles by turn' }).getByRole('listitem'),
  ).toHaveText(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
  const fills = () =>
    page.evaluate(
      (indices) => indices.map((index) => window.__atlas?.debugFill(index)),
      ['575_620', '576_620', '577_620', '615_645'].map(tileIndex),
    );
  const night = await fills();
  expect(new Set(night).size).toBeGreaterThan(2);
  await screenshot(page, 'reach-innsbruck-dark-en');
  await page.getByRole('button', { name: 'Light map' }).click();
  await expect.poll(fills).not.toEqual(night);
  await screenshot(page, 'reach-innsbruck-light-en');
  await expect.poll(() => new URL(page.url()).searchParams.get('reach')).toBe('575_620');
  await page.reload();
  await expect(legend).toContainText('Innsbruck');
  await legend.getByRole('button', { name: 'Close map view' }).click();
  await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('terrain');
  await expect.poll(() => new URL(page.url()).searchParams.has('reach')).toBe(false);
  await page.getByRole('button', { name: 'Movement range', exact: true }).click();
  await expect(legend).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(legend).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('terrain');
  await expect(page.getByRole('complementary', { name: 'Tile inspector' })).toBeVisible();
});

test('ranks the Arlberg corridor high and shares and reopens its closure', async ({
  page,
  browserName,
}) => {
  test.skip(!installed, 'Install the published Austria rules release');
  await page.addInitScript(() => {
    const longTasks: number[][] = [];
    Object.assign(window, { strategyLongTasks: longTasks });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longTasks.push([entry.startTime, entry.duration]);
    }).observe({ type: 'longtask', buffered: true });
  });
  await openTile(page, '559_616', undefined, 34);
  await expect
    .poll(() => page.evaluate(() => window.__atlas?.lineIdle && window.__atlas?.labelIdle))
    .toBe(true);
  const started = await page.evaluate(() => performance.now());
  await chooseChokepoints(page, 'Chokepoints');
  const legend = page.getByRole('region', { name: 'Chokepoints', exact: true });
  const reading = page.locator('.active-lens-reading');
  await expect(reading).toContainText(/4\.8\s*%/u);
  const marker = await page.evaluate(
    (index) => window.__atlas?.debugFill(index),
    tileIndex('559_616'),
  );
  expect(marker).toBe('#bf7b58');
  const measured = await Promise.all(
    page.workers().map((worker) =>
      worker.evaluate(() => {
        return performance.getEntriesByName('atlas:chokepoints').map(({ duration }) => duration);
      }),
    ),
  );
  const workerMs = measured.flat()[0];
  expect(workerMs).toBeLessThan(1_000);
  await screenshot(page, 'chokepoints-arlberg-dark-en');

  await page.getByRole('combobox', { name: 'Choose a corridor or tile' }).selectOption('559_616.E');
  await page.getByRole('button', { name: 'Close crossing', exact: true }).click();
  const impact = legend.getByTestId('strategy-impact');
  await expect(impact).toContainText('Cut off · 0 places');
  await expect(impact).toContainText('Noticeably longer (≥1 turn) · 2 places · 3,751 people');
  await expect(legend.getByText('Longest detour +18 points')).toBeHidden();
  await screenshot(page, 'closure-arlberg-summary-en');
  await legend.getByText('Affected places', { exact: true }).click();
  await expect(legend.getByText('Longest detour +18 points')).toBeVisible();
  const places = legend.locator('.places li');
  await expect(places.nth(0)).toHaveText(/St\. Anton am Arlberg\s*\+18 points/);
  await expect(places.nth(1)).toHaveText(/Lech\s*\+16 points/);
  await expect(places.nth(1)).toBeInViewport();
  await screenshot(page, 'closure-arlberg-details-en');
  await legend.getByText('How impact is measured', { exact: true }).click();
  await expect(legend.getByText(/GDP of places with noticeably longer routes/)).toBeVisible();
  const timings = await page.evaluate((start) => {
    const tasks = (window as Window & { strategyLongTasks?: number[][] }).strategyLongTasks ?? [];
    return { longTasks: tasks.filter(([at]) => at >= start), elapsedMs: performance.now() - start };
  }, started);
  if (screens)
    writeFileSync(
      join(screens, 'strategy-browser-timing.json'),
      JSON.stringify({ browserName, workerMs, ...timings }, null, 2) + '\n',
    );
  await expect.poll(() => new URL(page.url()).searchParams.get('blocked')).toBe('559_616.E');
  await page.reload();
  await expect(impact).toContainText('3,751 people');
  await legend.getByRole('button', { name: 'Reopen crossing' }).click();
  await expect(impact).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).searchParams.has('blocked')).toBe(false);

  await legend.getByText('Routes and towns', { exact: true }).click();
  await legend.getByRole('checkbox', { name: 'Include towns in neighbouring areas' }).check();
  await expect(reading).toContainText(/8\.4\s*%/u);
  await expect.poll(() => new URL(page.url()).searchParams.get('strategyFog')).toBe('1');
});

test('reports the Kleinwalsertal route found in the release and dismisses the note by keyboard', async ({
  page,
}) => {
  test.skip(!installed, 'Install the published Austria rules release');
  await openTile(page, '556_622', undefined, 48);
  const note = page.getByTestId('strategy-road-note');
  await expect(note).toHaveCount(0);
  await page.getByRole('button', { name: 'Movement range' }).click();
  await expect(note).toContainText(
    'Greetings from Kleinwalsertal! The road to the rest of Austria goes via Germany. Our map also finds a walking route over the mountains.',
  );
  await screenshot(page, 'kleinwalsertal-en');
  await page.getByRole('button', { name: 'DE · Deutsch', exact: true }).click();
  await expect(note).toContainText(
    'Grüße aus dem Kleinwalsertal! Mit dem Auto geht’s nach Österreich nur über Deutschland – unsere Karte findet trotzdem einen Weg: zu Fuß über die Berge.',
  );
  await page.getByRole('button', { name: 'EN · English', exact: true }).click();
  const close = note.getByRole('button', { name: 'Dismiss map note' });
  await close.focus();
  await expect(close).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(note).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Movement range', exact: true })).toBeVisible();
});

test.describe('on a German phone', () => {
  test.use({ locale: 'de-AT', viewport: { width: 390, height: 844 }, hasTouch: true });

  test('keeps both the reach and closure controls usable', async ({ page }) => {
    test.skip(!installed, 'Install the published Austria rules release');
    await openTile(page, '575_620', undefined, 17);
    await page.getByRole('button', { name: 'Bewegungsreichweite' }).tap();
    const reach = page.getByRole('region', { name: 'Bewegungsreichweite', exact: true });
    await expect(reach).toContainText('1 Runde = 3 Bewegungspunkte');
    await expect(reach).toContainText('Spielregel, keine Fahrzeit');
    await expect(reach.getByTitle('In 3 Runden erreichbar', { exact: true })).toBeVisible();
    await expect(
      reach.getByRole('list', { name: 'Erreichbare Kartenfelder nach Runde' }),
    ).toBeInViewport();
    await screenshot(page, 'reach-innsbruck-phone-de');
    const close = page.getByRole('button', { name: 'Felddetails schließen' });
    const zoom = page.locator('.map-tools button').first();
    const mapZoom = () => page.evaluate(() => window.__atlas!.view!.zoom);
    await zoom.tap({ trial: true });
    const interruption = await close.evaluateHandle((button) => ({
      zoom: new Promise<number | null>((resolve) => {
        const sheet = button.closest('#atlas-inspector')!;
        const observer = new MutationObserver(() => {
          if (sheet.isConnected) return;
          observer.disconnect();
          clearTimeout(timeout);
          if (!window.__atlas?.isRefitting) {
            resolve(null);
            return;
          }
          // Click in the same frame that dismissed the sheet, while the refit is active.
          const before = window.__atlas.view!.zoom;
          document.querySelector<HTMLButtonElement>('.map-tools button')!.click();
          resolve(before * 1.28);
        });
        const timeout = setTimeout(() => {
          observer.disconnect();
          resolve(null);
        }, 5000);
        observer.observe(sheet.parentElement!, { childList: true, subtree: true });
      }),
    }));
    await close.tap();
    const zoomed = await interruption.evaluate(({ zoom }) => zoom);
    await interruption.dispose();
    expect(zoomed, 'closing the untouched sheet started a refit').not.toBeNull();
    await expect(reach).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__atlas?.labelIdle)).toBe(true);
    await expect.poll(mapZoom).toBeCloseTo(zoomed!, 9);
    await zoom.tap();
    await expect.poll(mapZoom).toBeCloseTo(zoomed! * 1.28, 9);
    await reach.getByRole('button', { name: 'Kartenansicht schließen' }).tap();
    await expect(reach).toHaveCount(0);
    await expect.poll(() => new URL(page.url()).searchParams.has('reach')).toBe(false);

    await openTile(page, '559_616', 'chokepoints');
    const choke = page.getByRole('region', { name: 'Engstellen', exact: true });
    await expect(choke).toBeVisible();
    await page
      .getByRole('combobox', { name: 'Korridor oder Kartenfeld auswählen' })
      .selectOption('559_616.E');
    await page.getByRole('button', { name: 'Sperren', exact: true }).tap();
    await expect(choke.getByTestId('strategy-impact')).toContainText('Abgeschnitten · 0 Orte');
    await expect(choke.getByTestId('strategy-impact')).toContainText(
      'Spürbar länger (≥1 Runde) · 2 Orte · 3.751 Personen',
    );
    await expect(choke.getByRole('button', { name: 'Sperre aufheben' })).toBeInViewport();
    await screenshot(page, 'closure-arlberg-phone-de');
    await choke.getByRole('button', { name: 'Sperre aufheben' }).tap();
    await expect(choke.getByTestId('strategy-impact')).toHaveCount(0);
  });

  test('shows the Jungholz sign on municipality selection, even on a mixed hex', async ({
    page,
  }) => {
    test.skip(!installed, 'Install the published Austria rules release');
    await openTile(page, '557_628', undefined, 240);
    await expect.poll(() => page.evaluate(() => window.__atlas?.view?.zoom)).toBe(240);
    const note = page.getByTestId('strategy-road-note');
    await expect(note).toHaveCount(0);
    await openPhoneSearch(page);
    await page.getByRole('combobox', { name: 'Orte suchen' }).fill('Jungholz');
    await page.getByRole('option', { name: /Jungholz/ }).tap();
    const city = page.getByRole('complementary', { name: 'Gemeindeprofil' });
    await expect(city.getByRole('heading', { name: 'Jungholz', exact: true })).toBeVisible();
    await expect(city.getByTestId('strategy-road-note')).toContainText(
      'Jungholz hängt nur an einem einzigen Punkt am Sorgschrofen mit dem Rest Österreichs zusammen.',
    );
    await expect(note).toBeInViewport();
    await screenshot(page, 'jungholz-phone-de');
    await setHeaderLanguage(page, 'en');
    await expect(note).toContainText(
      'Jungholz touches the rest of Austria at a single point on the Sorgschrofen summit.',
    );
    await setHeaderLanguage(page, 'de');
    await note.getByRole('button', { name: 'Kartenhinweis schließen' }).tap();
    await expect(note).toHaveCount(0);
    await expect(city.getByRole('heading', { name: 'Jungholz', exact: true })).toBeVisible();

    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('[data-testid="strategy-road-note"]')) return;
        Object.assign(window, { noteAfterMapFrame: (window.__atlas?.renderedFrames ?? 0) > 0 });
        observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true });
    });
    await page.reload();
    await expect(note).toBeVisible();
    expect(await page.evaluate(() => Reflect.get(window, 'noteAfterMapFrame'))).toBe(true);
  });
});

test('visiting City View cancels a pending Chokepoints and closure restore together', async ({
  page,
}) => {
  test.skip(!installed, 'Requires the Austria strategy release');
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/edges/corridors.json', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/?release=at&lang=en&tile=559_616&lens=chokepoints&blocked=559_616.E');
  await expect(page.locator('.lens-feedback')).toContainText('Chokepoints');
  try {
    const search = page.getByRole('combobox', { name: 'Search places' });
    await search.fill('Graz');
    await page.getByRole('option', { name: /^Graz · Municipality/ }).click();
    await expect(page.locator('app-city-panel')).toBeVisible();
  } finally {
    release();
  }
  await expect(page.locator('.lens-feedback')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__atlas!.lens)).toBe('terrain');
  expect(new URL(page.url()).searchParams.has('blocked')).toBe(false);
  await expect(page.getByTestId('strategy-impact')).toHaveCount(0);
});
