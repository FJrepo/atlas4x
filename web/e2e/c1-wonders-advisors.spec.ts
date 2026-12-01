import { openLayers } from './legend';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import { WIDTH } from '../src/app/core/grid/grid';
import type { WonderFeature } from '../src/app/core/release/wonder-features';

const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const id: string | undefined = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).at
  : undefined;
const wonderFile = new URL(`${id}/tiles/wonder-features.json`, releases);
const hasC1 = existsSync(wonderFile);
const screens = process.env['ATLAS_C1_SCREEN_DIR'];
const graz = 'AT:gem:2026:60101';
const bregenz = 'AT:gem:2026:80207';

async function capture(page: Page, name: string) {
  if (!screens) return;
  mkdirSync(screens, { recursive: true });
  await page.screenshot({ path: join(screens, `${name}.png`), animations: 'disabled' });
}

for (const lang of ['en', 'de'] as const) {
  test(`the fixture's advisor median names its reporting population · ${lang}`, async ({
    page,
  }) => {
    const fixture = existsSync(aliases)
      ? JSON.parse(readFileSync(aliases, 'utf8')).fixture
      : undefined;
    test.skip(!fixture, 'Requires the published cross-border fixture');
    const german = lang === 'de';
    const advice = german ? 'Ratgeber' : 'Advisors';
    await page.goto(`/?release=fixture&city=${encodeURIComponent(bregenz)}`);
    if (german) await page.getByRole('button', { name: 'DE · Deutsch', exact: true }).click();
    const city = page.locator('app-city-panel');
    await city.getByRole('tab', { name: advice, exact: true }).click();
    // The median's reporting population and area travel with the defining fact's chip (tooltip and accessible text).
    const median = german
      ? 'Median der 118 Gemeinden mit Daten in Österreich'
      : 'Median of 118 municipalities with data in Austria';
    const chip = `.chip[title^="${median}"]`;
    await expect(city.locator(chip)).toBeVisible();
    await page.getByRole('button', { name: advice, exact: true }).click();
    const panel = page.getByRole('dialog', { name: advice, exact: true });
    await panel
      .locator('.topic')
      .filter({ has: page.locator(chip) })
      .locator('> summary')
      .click();
    await expect(panel.locator(chip)).toBeVisible();
  });

  test(`Wonders and Advisors · ${lang}`, async ({ page }) => {
    test.skip(!hasC1 && !screens, 'Install the C1 release to test real wonder features.');
    expect(hasC1, 'The C1 release is required for screenshot evidence').toBe(true);
    const features: WonderFeature[] = JSON.parse(readFileSync(wonderFile, 'utf8'));
    const peak = features.find(({ id }) => id === 'highest-dem-cell')!;
    const peakSite = peak.sites[0];
    const lake = features.find(({ id }) => id === 'largest-lake')!;
    const german = lang === 'de';
    const wonders = german ? 'Wunder' : 'Wonders';
    const advice = german ? 'Ratgeber' : 'Advisors';
    const economy = german ? 'Wirtschaft' : 'Economy';

    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/?release=at');
    if (german) await page.getByRole('button', { name: 'DE · Deutsch', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect
      .poll(() => page.evaluate(() => window.__atlas?.lineIdle && window.__atlas?.labelIdle))
      .toBe(true);

    const overlay = (await openLayers(page)).getByRole('checkbox', {
      name: german ? 'Wunder auf der Karte' : 'Wonders on the map',
      exact: true,
    });
    await overlay.check();
    await page.keyboard.press('Escape');
    await capture(page, `wonders-map-${lang}`);

    // Open the summit from its actual projected marker on the canvas.
    const pixel = await page.locator('canvas').evaluate(
      (canvas, { x, y, width }) => {
        const view = window.__atlas!.view!;
        const { left, top, width: cssWidth, height: cssHeight } = canvas.getBoundingClientRect();
        return {
          x: left + cssWidth / 2 + ((x - view.x) * view.zoom) / width,
          y: top + cssHeight / 2 - ((y - view.y) * view.zoom) / width,
        };
      },
      { ...peakSite, width: WIDTH },
    );
    await page.mouse.click(pixel.x, pixel.y);
    const peakCard = page.locator('app-wonder-card').filter({ hasText: peak.name[lang] });
    await expect(
      peakCard.getByText(
        german ? 'Höchster Punkt im Höhenmodell' : 'Highest point in the elevation model',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(peakCard).toContainText(german ? '≈ 3.738 m' : '≈ 3,738 m');
    await expect(peakCard).toContainText('EGM2008');
    await page
      .getByRole('button', { name: german ? 'Felddetails schließen' : 'Close tile inspector' })
      .click();

    const button = page.getByRole('button', { name: wonders, exact: true });
    await expect(button).toHaveAttribute(
      'title',
      german ? 'Wunderverzeichnis öffnen' : 'Open the Wonders index',
    );
    await button.click();
    const index = page.getByRole('dialog', { name: wonders, exact: true });
    const summit = features.find(({ id }) => id === 'highest-peak')!;
    const summitRecord = index.getByRole('button', {
      name: german ? /^Höchster Gipfel/ : /^Highest summit/,
    });
    await expect(summitRecord).toContainText(summit.name[lang]);
    await expect(summitRecord).toContainText(german ? '3.798 m' : '3,798 m');
    await expect(
      index.getByRole('button', { name: german ? /^Größte Seefläche/ : /^Largest lake area/ }),
    ).toContainText(lake.name[lang]);
    await capture(page, `wonders-index-${lang}`);
    await index.getByRole('searchbox').fill('Neusiedler');
    await expect(index.getByRole('button', { name: /Grossglockner|Großglockner/ })).toHaveCount(0);
    await index.getByRole('button', { name: /^Neusiedler See \/ Fertő/ }).click();
    await expect(index).toHaveCount(0);
    const lakeCard = page.locator('app-wonder-card').filter({ hasText: lake.name[lang] });
    await expect(lakeCard.getByText(lake.statistic!.name[lang], { exact: true })).toBeVisible();
    await expect(lakeCard.getByText('130 km²', { exact: true })).toBeVisible();
    await lakeCard.locator('summary').click();
    await expect(lakeCard.getByRole('link', { name: /OpenStreetMap/ })).toBeVisible();
    await capture(page, `wonder-card-${lang}`);

    const advisorButton = page.getByRole('button', { name: advice, exact: true });
    await advisorButton.click();
    const panel = page.getByRole('dialog', { name: advice, exact: true });
    await panel.locator('.topic > summary').filter({ hasText: economy }).first().click();
    await expect(panel.locator('.brief')).toHaveCount(9);
    await panel
      .locator('.brief[data-advisor="economy"]')
      .getByRole('button', { name: german ? 'Quellen' : 'Sources' })
      .click();
    await expect(panel.getByRole('link', { name: 'Eurostat', exact: true })).toHaveAttribute(
      'href',
      /^https:/,
    );
    await capture(page, `advisors-austria-${lang}`);

    await panel.getByRole('combobox').selectOption({ label: 'Tirol' });
    await expect(
      panel.locator('.topic > summary').filter({ hasText: 'Innsbruck' }).first(),
    ).toBeVisible();
    await expect(panel.locator('.brief')).toHaveCount(9);
    await capture(page, `advisors-tirol-${lang}`);
    await page.keyboard.press('Escape');
    await expect(advisorButton).toBeFocused();

    await page.goto(`/?release=at&city=${encodeURIComponent(graz)}`);
    if (german) await page.getByRole('button', { name: 'DE · Deutsch', exact: true }).click();
    const city = page.locator('app-city-panel');
    await expect(city.getByRole('heading', { name: 'Graz', exact: true })).toBeVisible();
    await city
      .getByRole('tab', { name: german ? 'Kultur & Tourismus' : 'Culture & tourism', exact: true })
      .click();
    await expect(
      city.locator('app-wonder-card').getByRole('heading', { name: /Eggenberg/ }),
    ).toBeVisible();
    await city.getByRole('tab', { name: advice, exact: true }).click();
    await expect(city.getByRole('heading', { name: economy, exact: true })).toBeVisible();
    const graz2 = (scope: typeof city) =>
      scope.locator('.brief[data-advisor="economy"] .bubble').filter({
        hasText: german ? /Graz.*Bruttoinlandsprodukt/ : /Graz.*gross domestic product/,
      });
    await expect(graz2(city).locator('.rank-default')).toHaveText(
      german ? 'Rang 2 / 2.092' : 'Rank 2 / 2,092',
    );

    await advisorButton.click();
    await expect(panel.getByRole('combobox')).toHaveValue(graz);
    await panel
      .locator('.topic')
      .filter({ has: page.locator('.bubble[data-metric="gdp.total"]') })
      .locator('> summary')
      .click();
    await expect(graz2(panel).locator('.comparison-fact')).toContainText(
      german ? 'Rang 2 von 2.092' : 'Rank 2 of 2,092',
    );
    await expect(
      panel
        .locator('.topic > summary')
        .filter({ hasText: german ? 'Ein prägendes Merkmal' : 'One defining fact' }),
    ).toBeVisible();
    await capture(page, `advisors-graz-${lang}`);
  });
}
