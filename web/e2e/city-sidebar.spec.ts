import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type {} from '../src/app/app';

const capture = process.env['ATLAS_POLISH_B_SCREEN_DIR'] ?? process.env['ATLAS_SIDEBAR_SCREEN_DIR'];
const hasAustria = existsSync(new URL('../../data/releases/aliases.json', import.meta.url));

test('Overview shows a small non-zero national ratio in both languages', async ({ page }) => {
  test.skip(!hasAustria, 'Requires the Austria release');
  await page.goto('/?release=at&city=AT%3Agem%3A2026%3A20409&lang=en');
  const standouts = page.locator('.standouts');
  await expect(
    standouts.getByRole('listitem').filter({ hasText: 'Overnight stays per resident' }),
  ).toContainText('0.022×');
  await page.getByRole('button', { name: /Deutsch/ }).click();
  await expect(
    standouts.getByRole('listitem').filter({ hasText: 'Nächtigungen je Einwohner' }),
  ).toContainText('das 0,022-Fache des Österreichwerts');
});

for (const [width, height, theme, language] of [
  [1600, 1000, 'dark', 'de'],
  [1600, 1000, 'light', 'en'],
  [390, 844, 'dark', 'de'],
] as const) {
  const phone = width === 390;
  const de = language === 'de';
  const tabs = de
    ? [
        'Überblick',
        'Bevölkerung',
        'Wirtschaft',
        'Klima & Natur',
        'Kultur & Tourismus',
        'Ratgeber',
        'Quellen',
      ]
    : [
        'Overview',
        'Population',
        'Economy',
        'Climate & nature',
        'Culture & tourism',
        'Advisors',
        'Sources',
      ];
  test.describe(`Graz City View · ${width} ${theme} ${language}`, () => {
    test.use({
      viewport: { width, height },
      locale: de ? 'de-AT' : 'en-GB',
      reducedMotion: 'reduce',
      hasTouch: phone,
      isMobile: phone,
    });

    test('keeps every tab visible and opens directly on the relevant content', async ({ page }) => {
      test.skip(!hasAustria, 'Requires the Austria release');
      if (capture) test.setTimeout(60_000);
      await page.addInitScript((id) => localStorage.setItem('atlas4x.theme', id), theme);
      await page.goto('/?release=at&city=AT%3Agem%3A2026%3A60101');
      const city = page.getByRole('complementary', {
        name: de ? 'Gemeindeprofil' : 'Municipality profile',
      });
      await expect(city.getByRole('heading', { name: 'Graz', exact: true })).toBeVisible();
      await expect(city.getByRole('tab')).toHaveText(tabs);
      const tabList = city.getByRole('tablist');
      const body = city.getByRole('tabpanel');
      const foot = page.locator('.bottom-bar');
      const lensCluster = foot.locator('.lens-cluster');
      const legend = page.locator('.map-meta');
      if (phone) {
        await expect(lensCluster).toBeHidden();
        await expect(legend).toHaveCount(0);
        await expect(
          city.getByRole('button', { name: 'Kartenoptionen · Ansicht, Ebenen und Legende' }),
        ).toBeVisible();
        await expect(page.getByRole('combobox', { name: 'Kartenansichten' })).toHaveCount(0);
        expect((await body.boundingBox())!.height).toBeGreaterThan(300);
      } else {
        await expect(lensCluster).toBeVisible();
        await expect(legend).toBeVisible();
      }
      await expect(city.locator('.district-chip dt')).toHaveText(de ? 'Bezirk' : 'District');
      await expect(city.locator('.district-chip dd')).toHaveText('Graz (Stadt)');

      const strip = (await tabList.boundingBox())!;
      const panel = (await city.boundingBox())!;
      const toolbar = (await foot.boundingBox())!;
      expect(panel.y + panel.height).toBeLessThanOrEqual(toolbar.y);
      expect(await tabList.evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(
        strip.width + 1,
      );

      if (capture) {
        await expect
          .poll(() => page.evaluate(() => window.__atlas?.lineIdle && window.__atlas.labelIdle), {
            timeout: 20_000,
          })
          .toBe(true);
      }
      for (const [index, label] of tabs.entries()) {
        const tab = city.getByRole('tab', { name: label });
        await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await expect(tabList.locator('[aria-selected="true"]')).toHaveCount(1);
        await expect(tab).toBeInViewport({ ratio: 1 });
        expect(await body.evaluate((node) => node.scrollTop)).toBe(0);
        const gap = await body.evaluate((node) => {
          const footer = document.querySelector('.bottom-bar')!;
          return footer.getBoundingClientRect().top - node.getBoundingClientRect().bottom;
        });
        expect(gap).toBeGreaterThan(0);
        if (index === 0) {
          const rank = body.locator('.population .ranks strong').first();
          await expect(rank).toHaveCSS('white-space', 'nowrap');
          expect(await rank.textContent()).toMatch(/^\s*[\d.,]+\u202f\/\u202f[\d.,]+\s*$/u);
          const cardBox = (await body.locator('.population').boundingBox())!;
          const rankBox = (await rank.boundingBox())!;
          expect(rankBox.x + rankBox.width).toBeLessThan(cardBox.x + cardBox.width);
          if (phone) {
            const science = body.getByText('Wissenschaft', { exact: true }).first();
            await expect(science).toHaveCSS('hyphens', 'none');
            expect(
              await science.evaluate((node) => {
                const range = document.createRange();
                range.selectNodeContents(node);
                return range.getClientRects().length;
              }),
            ).toBe(1);
          }
        } else if (index === 1) {
          const densityReference = body.locator('[data-compare="pop.density"] .compare-national');
          await expect(densityReference).toContainText(
            de ? 'Flächengewichteter Durchschnitt' : 'Area-weighted average',
          );
          await expect(densityReference).toContainText(
            de ? '2.092 Gemeinden mit Daten' : '2,092 municipalities with data',
          );
          await expect(
            body.locator(
              '[data-topic="attainment"], .pictogram-block[aria-labelledby="city-education"]',
            ),
          ).toHaveCount(1);
        } else if (index === 6) {
          const firstDataset = body.locator('.city-source-group li').first();
          const publisher = body.locator('.city-source-group').first();
          await expect(
            publisher.getByRole('heading', {
              name: de ? 'Statistik Austria' : 'Statistics Austria',
              exact: true,
              level: 3,
            }),
          ).toBeVisible();
          await expect(firstDataset.getByRole('link')).toBeInViewport();
          const title = firstDataset.getByRole('link');
          const licence = firstDataset.locator('.source-licence');
          await expect(licence).toContainText('CC BY 4.0');
          const [titleBox, licenceBox] = await Promise.all([
            title.boundingBox(),
            licence.boundingBox(),
          ]);
          expect(titleBox!.y + titleBox!.height).toBeLessThanOrEqual(licenceBox!.y);
          await expect(firstDataset.locator('summary')).toHaveText(
            de ? 'Bezugszeiträume der Kennzahlen' : 'Indicator reference periods',
          );
          await expect(publisher.locator('.source-wording')).toHaveText(
            de ? 'Originaltitel' : 'Original titles',
          );
          await expect(body.locator('.observations')).not.toHaveAttribute('open', '');
        } else if (index === 5) {
          await expect(body.locator('.brief').first()).toBeInViewport();
          await expect(body.locator('.scope')).toHaveCount(0);
          await expect(body.locator('.chip')).not.toHaveCount(0);
        }
        if (capture) {
          await page.screenshot({
            path: join(capture, `cityview-${width}-${theme}-${language}-tab${index + 1}.png`),
            scale: 'css',
          });
        }
      }

      const firstDataset = body.locator('.city-source-group li').first();
      await firstDataset.locator('.source-periods summary').click();
      // AEST now also feeds the GDP allocation (2023): pick its workplace period, not the first one.
      const period = firstDataset
        .locator('.source-periods dl > div')
        .filter({ hasText: de ? 'Beschäftigte am Arbeitsort' : 'Workplace employment' })
        .first();
      await expect(period.locator('dt')).toHaveText(de ? '31.10.2024' : '31 Oct 2024');
      await expect(period.locator('dd')).toContainText(
        de ? 'Beschäftigte am Arbeitsort' : 'Workplace employment',
      );
      const firstCredit = firstDataset.getByRole('link');
      await firstCredit.click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(firstCredit).toBeFocused();

      const firstTab = city.getByRole('tab', { name: tabs[0] });
      await city.getByRole('tab', { name: tabs[6] }).press('Home');
      await expect(firstTab).toBeFocused();
      await expect(firstTab).toHaveAttribute('aria-selected', 'true');
      await firstTab.press('End');
      await expect(city.getByRole('tab', { name: tabs[6] })).toBeFocused();

      await city.getByRole('tab', { name: tabs[4] }).click();
      const components = body.locator('.local-components');
      const heritageCount = components.getByText(
        de ? '2 UNESCO-Welterbe-Bestandteile in dieser Gemeinde' : /2 UNESCO World Heritage/,
      );
      await expect(heritageCount).toBeVisible();
      await heritageCount.click();
      if (de) await expect(components).toContainText('mehreren einzeln gelisteten Teilen');
      await expect(components).toHaveAttribute('open', '');
      await body.evaluate((node) => (node.scrollTop = node.scrollHeight));
      const bottom = (await body.boundingBox())!;
      expect(bottom.y + bottom.height).toBeLessThan(toolbar.y);
      await expect(body.locator('.compare-block').last()).toBeInViewport();
      if (phone) {
        await city.getByRole('button', { name: 'Gemeindeprofil schließen' }).click();
        await expect(lensCluster).toBeVisible();
        await expect(legend).toBeVisible();
      }
    });
  });
}

test('reflects the open Explorer and Cities panels in the phone header', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?release=mock-0.1');
  const explorer = page.getByRole('button', { name: 'Explorer', exact: true });
  const cities = page.getByRole('button', { name: 'Cities', exact: true });
  await expect(explorer).toHaveAttribute('aria-expanded', 'false');
  await explorer.click();
  await expect(explorer).toHaveAttribute('aria-expanded', 'true');
  const expandedBackground = await explorer.evaluate(
    (node) => getComputedStyle(node).backgroundColor,
  );
  expect(expandedBackground).not.toBe('rgba(0, 0, 0, 0)');
  await explorer.click();
  await expect(explorer).toHaveAttribute('aria-expanded', 'false');

  await cities.click();
  const index = page.getByRole('dialog', { name: 'Cities' });
  await expect(index).toBeVisible();
  await expect(cities).toHaveAttribute('aria-expanded', 'true');
  await expect(cities).toHaveCSS('background-color', expandedBackground);
  await page.keyboard.press('Escape');
  await expect(index).toBeHidden();
  await expect(cities).toHaveAttribute('aria-expanded', 'false');
});
