import { existsSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { placeTargetContains } from '../src/app/map/place-labels';
import { center, tileKey, WIDTH } from '../src/app/core/grid/grid';
import type {} from '../src/app/app';

const release = '/?release=mock-0.1';
const data = async <T>(page: Page, file: string): Promise<T> =>
  (await page.request.get(`/releases/mock-0.1/${file}`)).json();
const query = (url: string, key: string) => new URL(url).searchParams.get(key);

interface Units {
  id: string[];
  name: string[];
  parents: string[][];
  tiles: number[][];
  labelTile: number[];
}
interface TileIndex {
  q: number[];
  r: number[];
}

test('sorts terrain by the localized labels displayed in the table', async ({ page }) => {
  await page.goto(`${release}&explorer=municipality&sort=terrain.dominant&lang=de`);
  const grid = page.getByRole('grid');
  const terrain = grid.locator('.entry').getByRole('gridcell', { name: /^(Berge|Gletscher)$/ });
  await expect(terrain).toHaveText(['Berge', 'Berge', 'Gletscher']);
  await page.getByRole('button', { name: /English/ }).click();
  await expect(
    grid.locator('.entry').getByRole('gridcell', { name: /^(Glacier|Mountains)$/ }),
  ).toHaveText(['Glacier', 'Mountains', 'Mountains']);
});

test('opens lazily, sorts, filters, and links the table and map in both directions', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const requests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname.split('/explorer/')[1];
    if (path) requests.push(path);
  });
  await page.goto(release);
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
  await page.getByRole('button', { name: 'Data & edition' }).click();
  await expect(page.locator('.coverage-totals:visible')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#vintage-details:popover-open')).toHaveCount(0);
  const headerFiles = [
    'catalog.json',
    'district/gdp.total.json',
    'district/pop.total.json',
    'district/units.json',
    'municipality/gdp.total.json',
    'municipality/pop.total.json',
    'municipality/units.json',
  ];
  expect(requests.toSorted()).toEqual(headerFiles);
  const trigger = page.getByRole('button', { name: 'Explorer', exact: true });
  await trigger.click();
  const panel = page.getByRole('region', { name: 'Explorer', exact: true });
  const grid = panel.getByRole('grid');
  const rows = grid.locator('.entry');
  await expect(rows).toHaveCount(3);
  expect(requests).toContain('municipality/pop.density.json');
  expect(requests).not.toContain('district/pop.density.json');
  for (const path of headerFiles)
    expect(requests.filter((request) => request === path)).toHaveLength(1);
  const [units, index, pop] = await Promise.all([
    data<Units>(page, 'explorer/municipality/units.json'),
    data<TileIndex>(page, 'tiles/index.json'),
    data<{ values: number[] }>(page, 'explorer/municipality/pop.total.json'),
  ]);
  const sort = grid.getByRole('button', { name: 'Population people', exact: true });
  await sort.click();
  const ordered = units.name.toSorted(
    (a, b) => pop.values[units.name.indexOf(a)] - pop.values[units.name.indexOf(b)],
  );
  await expect(
    rows.getByRole('gridcell').filter({ hasText: /Tannengrund|Falkenried|Silberau/ }),
  ).toHaveText(ordered);
  await sort.click();
  await expect(
    rows.getByRole('gridcell').filter({ hasText: /Tannengrund|Falkenried|Silberau/ }),
  ).toHaveText(ordered.toReversed());
  await expect(
    grid.getByRole('columnheader', { name: 'Population people', exact: true }),
  ).toHaveAttribute('aria-sort', 'descending');

  // Column sets: the overview first, each theme and all columns; a hidden sort column falls back to Name.
  const sets = panel.getByRole('group', { name: 'Columns' });
  await expect(sets.getByRole('button', { name: /^Overview/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(grid.getByRole('columnheader')).toHaveCount(7);
  await sets.getByRole('button', { name: /^Economy/ }).click();
  await expect(grid.getByRole('columnheader')).toHaveCount(2);
  await expect(grid.getByRole('columnheader', { name: 'Name' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  await sets.getByRole('button', { name: /^All/ }).click();
  await expect(grid.getByRole('columnheader')).toHaveCount(8);
  await expect(grid).toHaveAttribute('aria-colcount', '8');
  await sort.click();
  await sort.click();
  await sets.getByRole('button', { name: /^Overview/ }).click();
  await expect(
    grid.getByRole('columnheader', { name: 'Population people', exact: true }),
  ).toHaveAttribute('aria-sort', 'descending');
  // Numbers are right-aligned; the hovered row offers its action.
  const firstRow = rows.first();
  await expect(firstRow.locator('.numeric').first()).toHaveCSS('justify-content', /end/);
  await firstRow.hover();
  const pin = firstRow.getByRole('button', { name: /^Show on map ·/ });
  await expect(pin).toHaveCSS('opacity', '1');
  await expect(pin).not.toHaveAttribute('title');

  const parent = panel.getByRole('combobox', { name: 'Filter by state or district' });
  await parent.selectOption({ label: 'Südwald' });
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Tannengrund');
  await parent.selectOption({ label: 'Westmark' });
  await expect(rows).toHaveCount(3);
  const search = panel.getByRole('searchbox', { name: 'Filter by name' });
  await search.fill('tännengrund');
  await expect(rows).toHaveCount(1);
  const tannengrund = units.name.indexOf('Tannengrund');
  const anchor = units.labelTile[tannengrund];
  const anchorKey = tileKey(index.q[anchor], index.r[anchor]);
  const canvas = page.getByRole('region', { name: 'Map', exact: true });
  const zoom = () => page.evaluate(() => window.__atlas?.view?.zoom ?? 0);
  // Side drawers refit the overview. Exercise selection at detail zoom here.
  const overviewZoom = await zoom();
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect.poll(zoom).toBeGreaterThan(overviewZoom);
  const tableZoom = await zoom();
  await rows.getByRole('gridcell', { name: 'Tannengrund', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__atlas?.selected)).toBe(anchorKey);
  await expect
    .poll(() => page.evaluate(() => window.__atlas?.explorerTiles))
    .toEqual(units.tiles[tannengrund]);
  await expect.poll(() => query(page.url(), 'unit')).toBe(units.id[tannengrund]);
  await expect.poll(zoom).toBeCloseTo(tableZoom, 5);

  await expect(panel.locator('.result')).toHaveText('1 municipality · Westmark');
  await expect(rows.locator('.numeric').first()).not.toHaveText('—');
  await expect(panel.locator('.pinned-row')).toHaveCount(0);
  await search.fill('Falkenried');
  await expect(rows).toHaveCount(1);
  await expect(
    panel.getByRole('button', { name: 'Show on map · Tannengrund', exact: true }),
  ).toHaveAccessibleDescription('On the map');
  await search.fill('');
  await expect(rows).toHaveCount(3);
  await expect(panel.locator('.pinned-row')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show the whole map' }).click();
  await expect.poll(zoom).toBeLessThan(tableZoom);
  // Pick a shared tile at a point clear of the map controls and any drawn place label.
  const shared = units.tiles[tannengrund]
    .filter((tile) => units.tiles.some((members, i) => i !== tannengrund && members.includes(tile)))
    .map((tile) => ({ tile, point: center(index.q[tile], index.r[tile]) }));
  // The camera URL is debounced. Project the tile and hit-test it in the same live view.
  let position: { tile: number; x: number; y: number } | undefined;
  await expect
    .poll(async () => {
      const candidates = await canvas.evaluate(
        (element, { shared, width }) => {
          const atlas = window.__atlas;
          const view = atlas?.view;
          if (!view || !atlas?.labelIdle) return undefined;
          const box = element.getBoundingClientRect();
          const mapCanvas = element.querySelector('canvas');
          const points = shared
            .flatMap(({ tile, point: [east, north] }) => {
              const x = box.x + box.width / 2 + ((east - view.x) / width) * view.zoom;
              const y = box.y + box.height / 2 - ((north - view.y) / width) * view.zoom;
              return [0, -0.25, 0.25].flatMap((dx) =>
                [0, -0.2, 0.2].map((dy) => ({
                  tile,
                  x: x + dx * view.zoom,
                  y: y + dy * view.zoom,
                })),
              );
            })
            .filter(({ x, y }) => document.elementFromPoint(x, y) === mapCanvas);
          return { points, targets: atlas.visiblePlaceTargets, left: box.left, top: box.top };
        },
        { shared, width: WIDTH },
      );
      position = candidates?.points.find(
        ({ x, y }) =>
          !candidates.targets.some((target) =>
            placeTargetContains(target, x - candidates.left, y - candidates.top),
          ),
      );
      return position;
    })
    .toBeDefined();
  await page.mouse.click(position!.x, position!.y);
  const ids = units.id.filter((_, i) => units.tiles[i].includes(position!.tile));
  expect(ids.length).toBeGreaterThan(1);
  // Only the municipality the tile inspector names is highlighted, not every unit sharing the hex.
  const inspected = page
    .getByRole('complementary', { name: 'Tile inspector' })
    .getByRole('heading', { level: 2 })
    .first();
  await expect(inspected).toBeVisible();
  const selectedRow = grid.locator('.entry[aria-selected="true"]');
  await expect(selectedRow).toHaveCount(1);
  await expect(selectedRow.locator('.name')).toHaveText((await inspected.innerText()).trim());
  expect(ids).toContain(await selectedRow.getAttribute('data-unit'));
  await expect(grid.locator('.entry.active')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => window.__atlas?.explorerTiles)).toEqual([]);

  const level = panel.getByRole('combobox', { name: 'Administrative level' });
  await level.selectOption('district');
  await expect(rows).toHaveCount(2);
  expect(requests).toContain('district/pop.density.json');
  await expect.poll(() => query(page.url(), 'explorer')).toBe('district');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(trigger).toBeFocused();

  await page.getByRole('button', { name: 'Deutsch' }).click();
  await trigger.click();
  await panel.getByRole('combobox', { name: 'Verwaltungsebene' }).selectOption('district');
  await panel.getByRole('searchbox', { name: 'Nach Namen filtern' }).fill('Südwald');
  await expect(panel.locator('.result')).toHaveText('1 Bezirk · Österreich');
  await panel.getByRole('searchbox', { name: 'Nach Namen filtern' }).fill('');
  await expect(panel.locator('.result')).toHaveText('2 Bezirke · Österreich');
});

test(
  'restores a district deep link and supports keyboard selection on mobile',
  { tag: '@smoke' },
  async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const [districts, tiles] = await Promise.all([
      data<Units>(page, 'explorer/district/units.json'),
      data<TileIndex>(page, 'tiles/index.json'),
    ]);
    const linked = districts.id[0];
    await page.goto(`${release}&explorer=district&unit=${encodeURIComponent(linked)}`);
    const panel = page.getByRole('region', { name: 'Explorer', exact: true });
    const grid = panel.getByRole('grid');
    const label = districts.labelTile[0];
    const area = page.locator('.area-inspector');
    await expect(area.getByRole('heading')).toHaveText(districts.name[0]);
    await expect(page.getByRole('complementary', { name: 'Tile inspector' })).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => window.__atlas?.explorerTiles))
      .toEqual(districts.tiles[0]);
    const target = tileKey(tiles.q[label], tiles.r[label]);
    await area.getByRole('button', { name: `Inspect map tile ${target}`, exact: true }).click();
    await expect(page.getByRole('complementary', { name: 'Tile inspector' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__atlas?.selected)).toBe(target);
    await page.getByRole('button', { name: 'Explorer' }).click();
    await panel.getByRole('combobox', { name: 'Administrative level' }).selectOption('district');
    const first = grid.locator('#explorer-row-0');
    await expect(first).toBeInViewport();
    await grid.focus();
    await page.keyboard.press('Home');
    await expect(first).toHaveClass(/\bcursor\b/);
    await page.keyboard.press('Enter');
    const firstByName = districts.name.indexOf(
      districts.name.toSorted((a, b) => a.localeCompare(b))[0],
    );
    await expect.poll(() => query(page.url(), 'unit')).toBe(districts.id[firstByName]);
    await expect(area.getByRole('heading')).toHaveText(districts.name[firstByName]);
  },
);

test('keeps the rendered row count bounded with 2,092 municipalities', async ({ page }) => {
  const count = 2092;
  const rows = Array.from({ length: count }, (_, i) => String(i).padStart(4, '0'));
  await page.route('**/releases/mock-0.1/explorer/**', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    if ('levels' in json) {
      json.levels.find(({ id }: { id: string }) => id === 'municipality').count = count;
    } else if ('id' in json) {
      const tile = json.labelTile[0];
      json.id = rows.map((row) => 'AT:gem:stress:' + row);
      json.name = rows.map((row) => 'Place ' + row);
      json.parents = rows.map(() => []);
      json.tiles = rows.map(() => [tile]);
      json.labelTile = rows.map(() => tile);
    } else {
      json.values = rows.map((_, i) => (typeof json.values[0] === 'string' ? json.values[0] : i));
      json.status = {};
    }
    await route.fulfill({ json });
  });
  await page.goto(`${release}&explorer=municipality&unit=AT%3Agem%3Astress%3A2091`);
  const grid = page.getByRole('grid', { name: 'Explorer' });
  await expect(grid).toHaveAttribute('aria-rowcount', '2093');
  await expect(grid.getByRole('gridcell', { name: 'Place 2091', exact: true })).toBeInViewport();
  expect(await grid.locator('.entry').count()).toBeLessThan(60);
  await grid.focus();
  await page.keyboard.press('Home');
  await expect(grid.getByRole('gridcell', { name: 'Place 0000' })).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect.poll(() => query(page.url(), 'unit')).toBe('AT:gem:stress:0000');
});

test('keeps virtual rows aligned across the phone breakpoint', async ({ page }) => {
  await page.goto(`${release}&explorer=municipality`);
  const grid = page.getByRole('grid', { name: 'Explorer' });
  const first = grid.locator('.entry').first();
  const second = grid.locator('.entry').nth(1);
  const stride = async () => (await second.boundingBox())!.y - (await first.boundingBox())!.y;
  await expect(first).toHaveCSS('height', '25px');
  expect(await stride()).toBe(25);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(first).toHaveCSS('height', '46px');
  expect(await stride()).toBe(46);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(first).toHaveCSS('height', '25px');
  expect(await stride()).toBe(25);
});

test('mirrors horizontal scroll once without writing it back to the source', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${release}&explorer=municipality`);
  const grid = page.getByRole('grid', { name: 'Explorer' });
  const header = grid.locator('.heading-scroll');
  const table = grid.locator('.table-scroll');
  await expect(grid.locator('.entry')).toHaveCount(3);
  for (const scroller of [header, table]) {
    await scroller.evaluate((element) => {
      const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollLeft')!;
      element.dataset['scrollWrites'] = '0';
      Object.defineProperty(element, 'scrollLeft', {
        get: () => descriptor.get!.call(element),
        set: (value) => {
          element.dataset['scrollWrites'] = String(Number(element.dataset['scrollWrites']) + 1);
          descriptor.set!.call(element, value);
        },
      });
    });
  }
  await table.evaluate((element) => element.scrollTo({ left: 100 }));
  await expect.poll(() => header.evaluate((element) => element.scrollLeft)).toBe(100);
  await header.evaluate((element) => element.scrollTo({ left: 160 }));
  await expect.poll(() => table.evaluate((element) => element.scrollLeft)).toBe(160);
  await expect(header).toHaveAttribute('data-scroll-writes', '1');
  await expect(table).toHaveAttribute('data-scroll-writes', '1');
});

test.describe('touch controls', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('unavailable cells use different symbols and a tap reveals their reason', async ({
    page,
  }) => {
    await page.route('**/explorer/municipality/pop.total.json', async (route) => {
      const json = await (await route.fetch()).json();
      json.values[0] = null;
      json.status = { 0: 'missing', 1: 'not_reported' };
      await route.fulfill({ json });
    });
    await page.goto(`${release}&explorer=municipality`);
    const panel = page.getByRole('region', { name: 'Explorer', exact: true });
    const missing = panel.getByRole('button', { name: 'Missing', exact: true });
    const notReported = panel.getByRole('button', { name: 'Not reported', exact: true });
    await expect(missing).toHaveText('—');
    await expect(notReported).toHaveText('n/r');
    await expect(panel.locator('.table-legend')).toContainText('— Missing value');
    await expect(panel.locator('.table-legend')).toContainText('n/r Not reported');
    await notReported.tap();
    const details = panel.locator('#explorer-value-details');
    await expect(details).toBeVisible();
    await expect(details).toHaveText('Not reported');
    await expect.poll(() => query(page.url(), 'unit')).toBeNull();
    await page.keyboard.press('Escape');
    await expect(details).toBeHidden();
    await missing.tap();
    await expect(details).toBeVisible();
    await expect(details).toHaveText('Missing');
  });
});

const austria = 'at-2026.12+rules-0.4.0.r2';
const austriaUnits = new URL(
  `../../data/releases/${austria}/explorer/municipality/units.json`,
  import.meta.url,
);
const austriaExplorer = `/?release=${encodeURIComponent(austria)}&explorer=municipality`;

test.describe('Austria Explorer audit regressions', () => {
  test.skip(!existsSync(austriaUnits), 'Requires the installed UX audit release');
  test.use({ reducedMotion: 'reduce', hasTouch: true });

  test('shows the German median age unit in Explorer', async ({ page }) => {
    await page.goto('/?release=at&explorer=municipality&sort=age.median&lang=de');
    await expect(
      page.getByRole('grid').getByRole('button', { name: /alter.*Jahre/i }),
    ).toBeVisible();
  });

  test('Abfaltersbach keeps its values in its own search result', async ({ page }) => {
    await page.goto(`${austriaExplorer}&unit=AT%3Agem%3A2026%3A70701&filter=Abfaltersbach`);
    const panel = page.getByRole('region', { name: 'Explorer', exact: true });
    const row = panel.getByRole('row', { selected: true });
    await expect(panel.locator('.result')).toHaveText(
      '1 municipality · Austria + neighbouring areas',
    );
    await expect(row.getByRole('gridcell', { name: 'Abfaltersbach', exact: true })).toBeVisible();
    await expect(row.locator('.numeric').first()).toHaveText(/^\s*\d/);
    await expect(panel.locator('.pinned-row')).toHaveCount(0);
    await panel.getByRole('searchbox').fill('Mühldorf');
    await expect(panel.locator('.pinned-row')).toHaveText('Abfaltersbach');
  });

  test('shows the nearest parent of both Mühldorfs in their row and pin labels', async ({
    page,
  }) => {
    await page.goto(`${austriaExplorer}&filter=M%C3%BChldorf`);
    const grid = page.getByRole('grid', { name: 'Explorer' });
    for (const district of ['Spittal an der Drau', 'Krems(Land)']) {
      const name = `Mühldorf · ${district}`;
      const cell = grid.getByRole('gridcell', { name, exact: true });
      await expect(cell.getByRole('button', { name: 'Show on map · ' + name })).toBeAttached();
      await expect(cell.locator('.qualifier')).toHaveText('· ' + district);
    }
    await page
      .getByRole('combobox', { name: 'Filter by state or district' })
      .selectOption({ label: 'Spittal an der Drau' });
    await expect(
      grid.getByRole('gridcell', { name: 'Mühldorf', exact: true }).locator('.qualifier'),
    ).toHaveCount(0);
  });

  test('labels estimates and opens the GDP method from the keyboard and by tap', async ({
    page,
  }) => {
    await page.goto(austriaExplorer);
    const grid = page.getByRole('grid', { name: 'Explorer' });
    await expect(
      grid.getByRole('button', { name: 'Estimated GDP million EUR', exact: true }),
    ).toBeVisible();
    const method = grid.getByRole('button', { name: 'Method for Estimated GDP', exact: true });
    await expect(method).toHaveText('ⓘ');
    await expect(method.locator('..').getByText('million EUR', { exact: true })).toBeVisible();
    await expect(
      grid.getByRole('button', { name: 'Method for Pop. density', exact: true }),
    ).toHaveText('≈');
    await method.focus();
    await page.keyboard.press('Enter');
    const details = page.locator('#explorer-value-details');
    await expect(details).toBeVisible();
    await expect(details).toContainText('Regional GDP is allocated');
    await page.keyboard.press('Escape');
    await expect(details).toBeHidden();
    await page.getByRole('button', { name: 'Deutsch' }).click();
    const german = grid.getByRole('button', { name: 'Methode für Geschätztes BIP', exact: true });
    await german.tap();
    await expect(details).toBeVisible();
    await expect(details).toContainText('Das regionale BIP wird');
  });

  test('Enter after scrolling opens the visibly focused G row', async ({ page }) => {
    const { name } = JSON.parse(readFileSync(austriaUnits, 'utf8')) as Units;
    const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
    const firstG = name.toSorted(collator.compare).findIndex((name) => /^G/i.test(name));
    expect(firstG).toBeGreaterThan(100);
    await page.goto(austriaExplorer);
    const grid = page.getByRole('grid', { name: 'Explorer' });
    const scroller = grid.locator('.table-scroll');
    await expect(grid.locator('.entry').first()).toBeInViewport();
    await grid.focus();
    await scroller.evaluate((element, index) => {
      const rowHeight = element.querySelector('.entry')!.getBoundingClientRect().height;
      element.scrollTop = index * rowHeight;
    }, firstG);
    const cursor = grid.locator('.entry.cursor');
    await expect(cursor.locator('.name')).toHaveText(/^\s*G/i);
    await expect(cursor).toBeInViewport({ ratio: 0.9 });
    await expect(cursor).toHaveCSS('outline-style', 'solid');
    await expect(cursor).toHaveCSS('outline-width', '2px');
    await expect(grid).toHaveAttribute('aria-activedescendant', (await cursor.getAttribute('id'))!);
    const nameToOpen = (await cursor.locator('.name').innerText()).split('\n')[0].trim();
    const id = await cursor.getAttribute('data-unit');
    await page.keyboard.press('Enter');
    await expect.poll(() => query(page.url(), 'unit')).toBe(id);
    const profile = page.getByRole('complementary', { name: 'Municipality profile' });
    await expect(profile.getByRole('heading', { name: nameToOpen, exact: true })).toBeVisible();
    const [profileBox, body, table] = await Promise.all([
      profile.boundingBox(),
      profile.locator('.city-body').boundingBox(),
      page.locator('app-explorer-panel').boundingBox(),
    ]);
    expect(body!.height).toBeGreaterThan(300);
    expect(profileBox!.x).toBeGreaterThanOrEqual(table!.x + table!.width);
    expect(profileBox!.y + profileBox!.height).toBeCloseTo(table!.y + table!.height, 0);
  });
});
