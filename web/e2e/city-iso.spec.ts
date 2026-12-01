import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';

const syntheticRoot = '/releases/mock-0.1/';
const municipality = 'explorer/municipality/';
const trendPath = municipality + 'population-trend.json';

async function addStructure(page: Page) {
  // Extend only this browser's mock release, using the normal hashed-file reader.
  const read = async <T>(path: string) =>
    (await (await page.request.get(syntheticRoot + path)).json()) as T;
  const [manifest, catalog, population] = await Promise.all([
    read<{ files: Record<string, string> }>('manifest.json'),
    read<{ columns: unknown[] }>('explorer/catalog.json'),
    read<{ values: number[] }>(municipality + 'pop.total.json'),
  ]);
  const years = [2020, 2021, 2022, 2023, 2024, 2025, 2026];
  const status = { '1': 'not_reported', '2': 'not_reported' };
  const end = population.values[0];
  const files = new Map<string, unknown>([
    ['explorer/catalog.json', catalog],
    [
      trendPath,
      {
        years,
        values: [[end - 20, end - 18, end - 15, end - 11, end - 6, end - 2, end], null, null],
        status,
        sources: ['synthetic'],
      },
    ],
  ]);
  for (const [category, count, austria, name] of [
    ['0to17', 15, 0.1, 'Aged 0–17'],
    ['18to34', 25, 0.25, 'Aged 18–34'],
    ['35to64', 25, 0.4, 'Aged 35–64'],
    ['65plus', 35, 0.25, 'Aged 65+'],
  ] as const) {
    for (const part of ['count', 'share']) {
      const id = `age.${category}.${part}`;
      const share = part === 'share';
      catalog.columns.push({
        id,
        level: 'municipality',
        label: { en: name, de: name },
        unit: share ? 'share' : 'persons',
        kind: share ? 'intensive' : 'extensive',
        method: 'measured',
        aggregation: share ? 'share' : 'sum',
        sources: ['synthetic'],
        referencePeriod: '2026-01-01',
        methodText: { en: 'Synthetic age groups', de: 'Synthetische Altersgruppen' },
        coverageByCountry: { AT: { reported: 1, total: 3 } },
        ...(share && { comparisonByCountry: { AT: austria } }),
      });
      files.set(municipality + id + '.json', {
        column: id,
        level: 'municipality',
        values: [share ? count / 100 : count, null, null],
        status,
      });
    }
  }
  for (const [path, value] of files) {
    const body = JSON.stringify(value);
    manifest.files[path] = 'sha256:' + createHash('sha256').update(body).digest('hex');
    await page.route('**' + syntheticRoot + path, (route) =>
      route.fulfill({ body, contentType: 'application/json' }),
    );
  }
  await page.route('**' + syntheticRoot + 'manifest.json', (route) =>
    route.fulfill({ json: manifest }),
  );
}

const panel = (page: Page) => page.locator('app-city-panel');

test('renders the badge, series, illustrated standout, and comparison legend in a mock release', async ({
  page,
}) => {
  await addStructure(page);
  await page.goto('/?release=mock-0.1&city=AT:gem:mock:1&lang=en');
  await expect(panel(page).locator('.city-badge')).toBeVisible();
  const trend = panel(page).getByRole('region', { name: 'Population trend' });
  await expect(trend).toContainText('+20');
  await expect(trend).toContainText('2020–2026');
  await expect(trend.locator('polyline')).toHaveAttribute('points', /^2\..+118\./u);
  await trend.getByText('Population by year & source').click();
  await expect(trend.locator('dt')).toHaveCount(7);
  await expect(panel(page).locator('.city-iso-standout')).toContainText('0.63× the Austrian share');
  await expect(panel(page).locator('.iso-standout-figure')).toBeVisible();

  await page.locator('#city-tab-people').click();
  const age = panel(page).locator('[data-topic="age"]');
  await expect(age.locator('.iso-figure')).toHaveCount(10);
  await expect(age.locator('.iso-figures')).toHaveAttribute('aria-hidden', 'true');
  await expect(age.locator('.iso-bar > span')).toHaveCount(4);
  await expect(age.locator('.iso-reference')).toContainText('Austrian average');
  await expect(age.getByText('Each figure ≈ 10 people')).toBeVisible();
  const shares = age.getByRole('table', { name: 'Generations' });
  await expect(shares.getByRole('columnheader', { name: 'Austria' })).toBeVisible();
  const high = shares.getByRole('row', { name: /Aged 0–17/u });
  await expect(high).toContainText('15%');
  await expect(high).toContainText('10%');
  await expect(high).toContainText('At least 1.5 times the Austrian share');
  await expect(shares.getByRole('row', { name: /Aged 35–64/u })).toContainText(
    'At most 0.67 times the Austrian share',
  );
  expect(
    (
      await new AxeBuilder({ page })
        .include('app-city-panel')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
        .analyze()
    ).violations,
  ).toEqual([]);

  await age.getByRole('button', { name: 'Sources for Generations' }).click();
  await panel(page).locator('.observations summary').click();
  const observation = panel(page).locator('[data-metric="age.0to17.share"]');
  await expect(observation).toContainText('2026-01-01');
  await expect(observation).toContainText('Synthetic age groups');
  await expect(observation).toContainText('1 of 3 municipalities with data');
});

test('keeps phone rows collapsed until keyboard activation and preserves unreported values', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await addStructure(page);
  await page.goto('/?release=mock-0.1&city=AT:gem:mock:1&cityTab=people&lang=en');
  const age = panel(page).locator('[data-topic="age"]');
  await expect(age.locator('summary')).toBeVisible();
  await expect(age.getByRole('table')).toHaveCount(0);
  await age.locator('summary').press('Enter');
  await expect(age.getByRole('table', { name: 'Generations' })).toBeVisible();
  expect(
    (
      await new AxeBuilder({ page })
        .include('app-city-panel')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
  await age.locator('summary').press('Space');
  await expect(age.getByRole('table')).toHaveCount(0);

  await page.goto('/?release=mock-0.1&city=AT:gem:mock:2&cityTab=people&lang=en');
  await expect(
    panel(page).getByText('These distributions were not reported for this municipality.'),
  ).toBeVisible();
  await expect(panel(page).locator('.city-iso-row')).toHaveCount(0);
  await page.locator('#city-tab-overview').click();
  await expect(panel(page).getByRole('region', { name: 'Population trend' })).toContainText(
    'Not reported',
  );
  await expect(panel(page).locator('.city-population-trend svg, .city-iso-standout')).toHaveCount(
    0,
  );
});

test('uses all five DATA-3 topics on the installed Austria release', async ({ page }) => {
  test.skip(
    !existsSync(
      new URL('../../data/releases/at-2026.15+rules-0.4.0/manifest.json', import.meta.url),
    ),
    'Requires the installed DATA-3 Austria release',
  );
  await page.goto('/?release=at-2026.15%2Brules-0.4.0&city=AT:gem:2026:70220&lang=de&cityTab=work');
  const workforce = panel(page).locator('.pictogram-block[aria-labelledby="city-work"]');
  await expect(workforce.locator('.figure-scale')).toHaveText(/Jede Figur ≈ [\d.]+ Personen/);
  await expect(workforce.locator('.row-label')).toHaveText([
    'Einwohner',
    'Beschäftigte am Arbeitsort',
  ]);
  await expect(workforce.locator('.note')).toContainText(
    'Erwartete Arbeitsplätze beim Österreich-Schnitt je Einwohner',
  );
  const assertFigureSize = async () => {
    expect(
      await workforce
        .locator('.figure')
        .evaluateAll((icons) => icons.every((icon) => icon.getBoundingClientRect().width >= 8)),
    ).toBe(true);
  };
  await assertFigureSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await assertFigureSize();
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const [tab, topics] of [
    ['work', ['sector', 'commute']],
    ['people', ['age', 'attainment', 'birthplace']],
  ] as const) {
    await page.locator('#city-tab-' + tab).click();
    await expect(panel(page).locator('.city-iso-row')).toHaveCount(topics.length);
    for (const topic of topics) {
      const row = panel(page).locator(`[data-topic="${topic}"]`);
      await expect(row.locator('.iso-figure')).toHaveCount(10);
      await expect(row.getByRole('columnheader', { name: 'Österreich' })).toBeVisible();
    }
  }
  await page.goto('/?release=at-2026.15%2Brules-0.4.0&city=LI:gem:2026:7001&lang=en&cityTab=work');
  await expect(
    panel(page).getByText('No labour market data is available for Liechtenstein.'),
  ).toBeVisible();
  await expect(panel(page).locator('.city-iso-row')).toHaveCount(0);
});
