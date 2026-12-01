import { existsSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';

const release = 'at-2026.15+rules-0.4.0';
const installed = existsSync(
  new URL(`../../data/releases/${release}/manifest.json`, import.meta.url),
);
const isoPeriod = /\b\d{4}-\d{2}(?:-\d{2})?\b/;

async function openAtlas(page: Page, lang: 'de' | 'en', theme: 'dark' | 'light') {
  await page.addInitScript((value) => localStorage.setItem('atlas4x.theme', value), theme);
  await page.goto(`/?release=${encodeURIComponent(release)}&lang=${lang}`);
}

async function expectAlignedPopulationTags(dialog: Locator) {
  const header = (await dialog.locator('.city-list-heading span').boundingBox())!;
  const tags = await dialog.locator('.city-row .city-badge').evaluateAll((badges) =>
    badges.map((badge) => {
      const { left, right, top, bottom, width, height } = badge.getBoundingClientRect();
      const row = badge.closest('.city-row')!;
      const alignWith = matchMedia('(max-width: 640px)').matches
        ? row.querySelector('.city-row-meta')!
        : row.nextElementSibling!;
      const pin = alignWith.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(badge.querySelector('.badge-value')!);
      const text = range.getBoundingClientRect();
      const tip = parseFloat(getComputedStyle(badge).clipPath.slice('polygon('.length));
      return {
        width,
        height,
        right,
        tip,
        centerOffset: (top + bottom - pin.top - pin.bottom) / 2,
        textInset: Math.min(text.left - left, right - text.right),
      };
    }),
  );
  expect(tags.length).toBeGreaterThan(0);
  for (const tag of tags) {
    expect(tag.width).toBe(tags[0].width);
    expect(tag.right).toBeCloseTo(header.x + header.width, 0);
    expect(tag.centerOffset).toBeCloseTo(0, 0);
    expect(tag.tip).toBeCloseTo(tag.height / Math.sqrt(12), 2);
    expect(tag.textInset).toBeGreaterThan(tag.tip);
  }
}

test.describe('Austria Cities records and data dates', () => {
  test.skip(!installed, 'Requires the Austria edition with the population series and median age');
  test.use({ reducedMotion: 'reduce' });

  test('recomputes the cards for each browse population and opens City View by keyboard', async ({
    page,
  }) => {
    await openAtlas(page, 'de', 'dark');
    await page.getByRole('button', { name: 'Städte', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Städte', exact: true });
    const records = dialog.getByRole('region', { name: 'Stadtrekorde' });
    const cards = records.getByRole('button');
    const winners = cards.locator('.record-place strong');
    await expect(winners).toHaveText([
      'Wien',
      'Strasshof an der Nordbahn',
      'Imst',
      'Mattighofen',
      'Rattenberg',
    ]);
    await expect(cards.locator('svg.locator circle.ring')).toHaveCount(5);
    await expect(cards.nth(1)).toContainText('Ab 5.000 Einwohnern im Jahr 2026');
    await expect(cards.first().locator('.record-value')).toHaveText('2,04 Mio.');
    const rows = dialog.locator('.city-row');
    await expect(dialog.getByRole('status')).toHaveText(
      /205 Städte · Suche in allen 2[.]249 Gemeinden/,
    );
    await expect(dialog.locator('.city-list-heading')).toHaveText('Einwohner');
    await expect(dialog.locator('.row-pin').first()).toHaveCSS('opacity', '1');
    await expect(rows.first().locator('.badge-value')).toHaveText('2,04 Mio.');
    const graz = rows.filter({ has: page.getByText('Graz', { exact: true }) });
    await expect(graz.locator('.status-chip')).toHaveText('Statutarstadt');
    await expect(graz.locator('.badge-value')).toHaveText('306.971');
    await expectAlignedPopulationTags(dialog);

    const filter = dialog.getByRole('combobox');
    await filter.selectOption('markets');
    await expect(cards.first()).toContainText('Größte Gemeinde');
    await expect(cards.first()).not.toContainText('Wien');
    await expect(records.locator('[data-city-record=Smallest]')).toHaveCount(0);
    await expect(rows.first().locator('.status-chip')).toHaveText('Marktgemeinde');
    await filter.selectOption('population');
    await expect(records.locator('[data-city-record=Smallest] .record-value')).toHaveText(
      /^[\d.]+$/,
    );
    await expect(records.locator('[data-city-record=Smallest]')).not.toContainText('Rattenberg');

    const search = dialog.getByRole('searchbox');
    await search.fill('Hallstatt');
    await expect(records).toHaveCount(0);
    await expect(rows.filter({ has: page.getByText('Hallstatt', { exact: true }) })).toBeVisible();
    await expectAlignedPopulationTags(dialog);
    await expect(filter).toBeDisabled();
    await search.clear();
    await expect(filter).toHaveValue('population');
    await filter.selectOption('cities');
    await search.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(cards.last()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(page.locator('app-city-panel h2')).toHaveText('Rattenberg');
  });

  test('snaps between cards on a phone and keeps the search and list visible', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openAtlas(page, 'en', 'light');
    await page.getByRole('button', { name: 'Cities', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Cities', exact: true });
    const strip = dialog.locator('.records');
    const cards = strip.getByRole('button');
    await expect(cards).toHaveCount(5);
    await expect(strip).toHaveCSS('scroll-snap-type', 'x mandatory');
    await expect(cards.first()).toBeInViewport({ ratio: 0.95 });
    await expect(cards.last()).not.toBeInViewport();
    await expect(dialog.getByRole('searchbox')).toBeInViewport();
    await expect(dialog.locator('.city-row').first()).toBeInViewport();
    await expectAlignedPopulationTags(dialog);
    await cards.last().focus();
    await expect(cards.last()).toBeInViewport({ ratio: 0.95 });
  });

  for (const lang of ['de', 'en'] as const) {
    test(`shows six collapsed topics and readable dates at 1280 and 1600 in ${lang}`, async ({
      page,
    }) => {
      const german = lang === 'de';
      await page.setViewportSize({ width: 1280, height: 800 });
      await openAtlas(page, lang, german ? 'dark' : 'light');
      const trigger = page.getByRole('button', {
        name: german ? 'Datenstand & Ausgabe' : 'Data & edition',
      });
      await trigger.press('Enter');
      const popover = page.locator('#vintage-details');
      await expect(trigger).toHaveAttribute('aria-pressed', 'true');
      const topics = popover.locator('.vintage-topic');
      const population = topics.first().locator('summary');
      await expect(popover.getByRole('heading', { level: 2 })).toHaveText(
        german ? 'Datenstand & Ausgabe' : 'Data & edition',
      );
      await expect(popover.locator('.coverage-totals')).toBeVisible();
      await expect(population).toHaveText(
        german ? 'Bevölkerung · Stand 1. Jänner 2026' : 'Population · As of 1 January 2026',
      );
      await expect(topics).toHaveCount(6);
      const technical = popover.locator('.technical-edition');
      await expect(technical.locator('.current-edition')).toBeHidden();
      for (const viewport of [
        { width: 1280, height: 800 },
        { width: 1600, height: 900 },
      ]) {
        await page.setViewportSize(viewport);
        await expect(popover).toBeInViewport({ ratio: 1 });
        expect(await popover.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
      }
      await page.keyboard.press('Tab');
      await expect(popover).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(popover.locator('.vintage-close')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(population).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(topics.first()).toHaveAttribute('open', '');
      const culture = topics.last();
      await culture.locator('summary').press('Enter');
      await expect(topics.first()).not.toHaveAttribute('open', '');
      const periods = culture.locator('dd');
      await expect(periods).toContainText(
        german
          ? [
              'Wikidata-Stand 2026',
              'Sommersaison 2025 (Mai–Okt.)',
              'Wintersaison 2024/25 (Nov.–Apr.)',
            ]
          : [
              'Wikidata snapshot 2026',
              'Summer season 2025 (May–Oct)',
              'Winter season 2024/25 (Nov–Apr)',
            ],
      );
      expect(
        (await popover.locator('.vintage-periods dd').allTextContents()).join(' '),
      ).not.toMatch(isoPeriod);
      await technical.locator('summary').press('Enter');
      await expect(technical.locator('dd')).toHaveText(release);
      await page.keyboard.press('Escape');
      await expect(popover).toBeHidden();
      await expect(trigger).toBeFocused();
    });
  }
});
