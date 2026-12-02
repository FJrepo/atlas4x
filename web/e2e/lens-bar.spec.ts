import { setHeaderLanguage } from './masthead';
import { legendDisclosure, openLayers } from './legend';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Lens } from '../src/app/core/release/release';
import type {} from '../src/app/app';

const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const at = existsSync(aliases) ? JSON.parse(readFileSync(aliases, 'utf8')).at : undefined;
const catalogue = new URL(`${at}/lenses.json`, releases);
const wonders = existsSync(new URL(`${at}/tiles/wonder-features.json`, releases));
const strategy = existsSync(new URL(`${at}/tiles/terrain.passable.json`, releases));
const unesco = existsSync(new URL(`${at}/tiles/unesco-features.json`, releases));
const relief = existsSync(new URL(`${at}/relief/index.json`, releases));
const lakeMarkers =
  !existsSync(new URL(`${at}/features/lake-shapes.json`, releases)) &&
  ['features/lakes.json', 'tiles/lake-features.json'].some((path) =>
    existsSync(new URL(`${at}/${path}`, releases)),
  );
const transport = ['roads-major', 'rail'].some((layer) =>
  existsSync(new URL(`${at}/lines/${layer}.json`, releases)),
);
/** Rules editions with yields add the derived Yields group: the total view and one lens per yield. */
const metricsFile = new URL(`${at}/metrics.json`, releases);
const yieldCount = existsSync(metricsFile)
  ? (JSON.parse(readFileSync(metricsFile, 'utf8')) as { id: string; method: string }[]).filter(
      ({ id, method }) => id.startsWith('yield.') && method === 'rule',
    ).length
  : 0;
const yieldLenses = yieldCount > 1 ? yieldCount + 1 : yieldCount;

for (const width of [390, 1280, 1600]) {
  test(`groups the Austria lens catalogue and keeps map controls reachable at ${width}px`, async ({
    page,
  }) => {
    test.skip(!existsSync(catalogue), 'The published Austria release is optional');
    const lenses: Lens[] = JSON.parse(readFileSync(catalogue, 'utf8'));
    expect(lenses.length).toBeGreaterThanOrEqual(17);
    const environment = lenses.filter(({ metric }) => /^(climate|protected)\./.test(metric));
    const heritageTourism = lenses.filter(({ metric }) => /^(heritage|tourism)\./.test(metric));
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.goto('/?release=at&lens=education-tertiary');
    await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);

    for (const config of [
      {
        language: 'Deutsch',
        code: 'de',
        nav: 'Kartenansichten',
        sections: ['Gelände', 'Bevölkerung', 'Wirtschaft', 'Bildung'],
        yields: 'Erträge',
        environment: 'Klima & Natur',
        heritageTourism: 'Kultur & Tourismus',
        unesco: 'Welterbe-Markierungen auf der Karte',
        wonders: 'Wunder',
        wonderLayer: 'Wunder auf der Karte',
        corridors: 'Grenzquerungen (Korridore)',
        corridorShort: 'Grenzquerungen',
        transport: 'Autobahnen & Bahn',
      },
      {
        language: 'English',
        code: 'en',
        nav: 'Map views',
        sections: ['Terrain', 'Population', 'Economy', 'Education'],
        yields: 'Yields',
        environment: 'Climate & nature',
        heritageTourism: 'Culture & tourism',
        unesco: 'World Heritage markers',
        wonders: 'Wonders',
        wonderLayer: 'Wonders on the map',
        corridors: 'Tile crossings (corridors)',
        corridorShort: 'Tile crossings',
        transport: 'Motorways & rail',
      },
    ] as const) {
      await setHeaderLanguage(page, config.code);
      const nav = page.getByRole('navigation', { name: config.nav });
      const trigger = nav.locator('.lens-menu-trigger');
      const menu = nav.locator('#lens-menu');
      const currentLabel = lenses.find(({ id }) => id === 'education-tertiary')!.label[config.code];
      await expect(trigger).toContainText(currentLabel);
      await expect(trigger).toBeInViewport({ ratio: 1 });
      const layerMenu = await openLayers(page);
      const layers = page.locator('.layers-trigger');
      const checked = layerMenu.locator('input:checked');
      const names = page.locator('.layer-names');
      await expect(names.locator('span, button[aria-pressed="true"]')).toHaveCount(
        await checked.count(),
      );
      const corridors = layerMenu.getByRole('checkbox', { name: config.corridors });
      await expect(corridors).toHaveAccessibleDescription(/.+/u);
      await expect(
        layerMenu.getByRole('checkbox', { name: config.transport }),
      ).toHaveAccessibleDescription(/.+/u);
      await corridors.check();
      await expect(names.getByText(config.corridorShort, { exact: true })).toBeVisible();
      await expect(corridors).toBeEnabled();
      await corridors.uncheck();
      await expect(names.getByText(config.corridorShort, { exact: true })).toHaveCount(0);
      await expect(layers).toBeInViewport({ ratio: 1 });
      await expect(layers).toHaveAccessibleName(config.code === 'de' ? 'Ebenen' : 'Layers');
      const moreBox = (await trigger.boundingBox())!;
      const layersBox = (await layers.boundingBox())!;
      expect(
        moreBox.y + moreBox.height <= layersBox.y || moreBox.x + moreBox.width < layersBox.x,
      ).toBe(true);
      await expect(page.getByRole('checkbox', { name: config.corridors })).toBeInViewport({
        ratio: 1,
      });

      // State borders, corridors and the optional layers in this edition.
      await expect(layerMenu.locator('input')).toHaveCount(
        2 +
          Number(lakeMarkers) +
          Number(unesco) +
          Number(wonders) +
          Number(relief) +
          Number(transport),
      );
      if (wonders) {
        await expect(
          page.getByRole('checkbox', { name: config.wonderLayer, exact: true }),
        ).toBeInViewport({ ratio: 1 });
        await expect(
          page.getByRole('button', { name: config.wonders, exact: true }),
        ).toBeInViewport({ ratio: 1 });
      }
      if (unesco) {
        await expect(page.getByRole('checkbox', { name: config.unesco })).toBeInViewport({
          ratio: 1,
        });
      }
      // On phones Passability lives under the views menu (R2-CHROME compact dock).
      await expect(nav.locator(':scope > button')).toHaveCount(width === 390 ? 3 : 4);

      await page.keyboard.press('Escape');
      await trigger.focus();
      await page.keyboard.press('Enter');
      await expect(menu).toBeVisible();
      const sections = [
        config.sections[0],
        ...(yieldLenses ? [config.yields] : []),
        ...config.sections.slice(1),
        ...(environment.length ? [config.environment] : []),
        ...(heritageTourism.length ? [config.heritageTourism] : []),
      ];
      await expect(menu.locator('.lens-menu-groups').getByRole('heading')).toHaveText(sections);
      await expect(menu.locator('.lens-menu-groups').getByRole('button')).toHaveCount(
        lenses.length + Number(strategy) + yieldLenses,
      );
      if (strategy) {
        await expect(
          menu.getByRole('button', {
            name: config.code === 'de' ? 'Engstellen' : 'Chokepoints',
            exact: true,
          }),
        ).toBeVisible();
      }
      for (const { label } of lenses) {
        await expect(
          menu.getByRole('button', { name: label[config.code], exact: true }),
        ).toBeVisible();
      }
      if (environment.length) {
        const group = menu.getByRole('region', { name: config.environment });
        await expect(group.getByRole('button')).toHaveText(
          environment.map(({ label }) => label[config.code]),
        );
      }
      const selected = menu.getByRole('button', { name: currentLabel, exact: true });
      await expect(selected).toHaveAttribute('aria-pressed', 'true');

      if (width === 1600 && config.code === 'en' && process.env['ATLAS_W2_SCREEN_DIR']) {
        await expect.poll(() => page.evaluate(() => window.__atlas?.labelIdle)).toBe(true);
        await page.screenshot({
          path: join(process.env['ATLAS_W2_SCREEN_DIR'], 'at-lens-menu.png'),
        });
      }

      await page.keyboard.press('Tab');
      await expect(menu.getByRole('button').first()).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
      await expect(trigger).toBeFocused();

      await trigger.click();
      const economy = menu.getByRole('region', { name: config.sections[2] });
      const workplace = lenses.find(({ id }) => id === 'workplace-total')!;
      await economy
        .getByRole('button', { name: workplace.label[config.code], exact: true })
        .focus();
      await page.keyboard.press('Space');
      await expect(menu).toBeHidden();
      await expect(trigger).toBeFocused();
      await expect.poll(() => new URL(page.url()).searchParams.get('lens')).toBe(workplace.id);
      await nav.locator(':scope > button').first().click();
      await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('terrain');
      await trigger.click();
      await selected.click();
      await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('education-tertiary');
    }
  });
}

test('active layer names stay visible and the legend keeps its directional control', async ({
  page,
}) => {
  test.skip(!existsSync(catalogue), 'The published Austria release is optional');
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto('/?release=at');
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
  await page.getByRole('button', { name: 'Deutsch' }).click();
  const layers = page.getByRole('button', { name: 'Ebenen', exact: true });
  const names = page.locator('.layer-names');
  await expect(names).toBeVisible();
  await page.setViewportSize({ width: 2000, height: 900 });
  const menu = await openLayers(page);
  const corridors = menu.getByRole('checkbox', { name: 'Grenzquerungen (Korridore)' });
  await corridors.check();
  await expect(corridors).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(layers).toHaveAccessibleDescription(/Grenzquerungen/u);
  await expect(names).toContainText('Grenzquerungen');

  const legend = legendDisclosure(page);
  const marker = legend.locator('.panel-chevron');
  const direction = () =>
    marker.evaluate((node) => Math.sign(new DOMMatrixReadOnly(getComputedStyle(node).transform).a));
  async function expectClearScale() {
    const layersBox = (await layers.boundingBox())!;
    const scaleBox = (await page.locator('.map-scale').boundingBox())!;
    expect(layersBox.x + layersBox.width).toBeLessThan(scaleBox.x);
  }
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(legend).toHaveText(/Legende/u);
    await expect(legend).toBeInViewport({ ratio: 1 });
    if (width >= 1280) {
      const masthead = page.getByRole('banner');
      await expect(
        masthead.getByRole('button', { name: 'Ratgeber', exact: true }).locator('span'),
      ).toBeVisible();
      await expect(
        masthead.getByRole('button', { name: 'Wunder', exact: true }).locator('span'),
      ).toBeVisible();
      await expectClearScale();
    }
    if (width === 390) await openLayers(page);
    await expect(names).toBeInViewport({ ratio: 1 });
    await expect(names.getByText('Grenzquerungen', { exact: true })).toBeInViewport({ ratio: 1 });
    if (width === 390) await page.keyboard.press('Escape');
    if ((await legend.getAttribute('aria-expanded')) === 'true') await legend.click();
    await expect(legend).toHaveAttribute('aria-expanded', 'false');
    expect(await direction()).toBe(1);
    await legend.click();
    await expect(legend).toHaveAttribute('aria-expanded', 'true');
    expect(await direction()).toBe(-1);
  }

  await page.setViewportSize({ width: 1472, height: 900 });
  await page.goto('/?release=at&lens=tourism-winter-intensity');
  await expect
    .poll(() => page.evaluate(() => window.__atlas?.lens))
    .toBe('tourism-winter-intensity');
  await page.getByRole('button', { name: 'Deutsch' }).click();
  await expectClearScale();
});

test('desktop dock toggles stay in place and agree with the Layers menu', async ({ page }) => {
  test.skip(
    !existsSync(catalogue) || !transport || !wonders || !relief,
    'Requires the Austria overlays',
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?release=at&lang=de');
  const viewsLabel = page.locator('.lens-menu-trigger .lens-menu-short');
  await expect(viewsLabel).toHaveText('Mehr');
  await expect(viewsLabel).toBeVisible();
  expect(await viewsLabel.evaluate((label) => label.scrollWidth)).toBeLessThanOrEqual(
    await viewsLabel.evaluate((label) => label.clientWidth),
  );
  const dock = page.locator('.layer-names');
  for (const name of ['Autobahnen & Bahn', 'Wunder auf der Karte', 'Relief']) {
    const toggle = dock.getByRole('button', { name, exact: true });
    await expect(toggle).toBeInViewport({ ratio: 1 });
    const before = await toggle.getAttribute('aria-pressed');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', String(before === 'false'));
    const menu = await openLayers(page);
    const checkbox = menu.getByRole('checkbox', { name, exact: true });
    await expect(checkbox).toBeChecked({ checked: before === 'false' });
    await page.keyboard.press('Escape');
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-pressed', before!);
  }
});
