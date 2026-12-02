import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type {} from '../src/app/app';
import { chooseLens } from './legend';

const mock = new URL('../../data/releases/mock-0.1/', import.meta.url);
const target = 'fixture-2026.2+rules-0.2.0.r2';
const legacy = 'legacy';

test.beforeEach(async ({ page }) => {
  for (const id of [target, legacy]) {
    const base = `/releases/${id}/`;
    await page.route(
      (url) => decodeURIComponent(url.pathname).startsWith(base),
      async (route) => {
        const path = decodeURIComponent(new URL(route.request().url()).pathname).slice(base.length);
        const body = await readFile(new URL(path, mock), 'utf8');
        await route.fulfill({
          contentType: 'application/json',
          body:
            path === 'manifest.json'
              ? JSON.stringify({
                  ...JSON.parse(body),
                  releaseId: id,
                  releaseRevision: id === target ? 2 : undefined,
                })
              : body,
        });
      },
    );
  }
  await page.route('**/releases/index.json', (route) =>
    route.fulfill({
      json: [
        { id: target, title: 'Fixture revision 2' },
        { id: legacy, title: 'Legacy release' },
      ],
    }),
  );
});

test('offers aliases first, shows the resolved id, and keeps the alias through URL updates', async ({
  page,
}) => {
  await page.route('**/releases/aliases.json', (route) => route.fulfill({ json: { at: target } }));
  await page.goto('/');
  await expect
    .poll(() => page.evaluate(() => window.__atlas))
    .toMatchObject({
      ready: true,
      releaseId: target,
    });
  await page.getByRole('button', { name: 'Data & edition' }).click();
  const picker = page.getByRole('combobox', { name: 'Change edition' });
  await expect(picker).toHaveValue('');
  await expect(picker.locator('option[value=at]')).toHaveCount(0);
  await page.locator('.technical-edition summary').click();
  await expect(page.locator('.current-edition dd')).toHaveText(target);
  await page.keyboard.press('Escape');
  await chooseLens(page, 'Elevation');
  await expect.poll(() => new URL(page.url()).searchParams.get('lens')).toBe('elevation');
  expect(new URL(page.url()).searchParams.get('release')).toBe('at');
});

test('opens a hand-typed release ID containing a plus', async ({ page }) => {
  await page.goto(`/?release=${target}`);
  await expect
    .poll(() => page.evaluate(() => window.__atlas))
    .toMatchObject({
      ready: true,
      releaseId: target,
    });
  await expect.poll(() => new URL(page.url()).searchParams.get('release')).toBe(target);
});

for (const missing of [true, false]) {
  test(`opens a release id when ${missing ? 'aliases.json is missing' : 'no alias matches'}`, async ({
    page,
  }) => {
    await page.route('**/releases/aliases.json', (route) =>
      missing ? route.fulfill({ status: 404 }) : route.fulfill({ json: { fixture: target } }),
    );
    await page.goto(`/?release=${legacy}`);
    await expect
      .poll(() => page.evaluate(() => window.__atlas))
      .toMatchObject({
        ready: true,
        releaseId: legacy,
      });
    await page.getByRole('button', { name: 'Data & edition' }).click();
    const picker = page.getByRole('combobox', { name: 'Change edition' });
    await expect(picker).toHaveValue('');
    await expect(picker.locator('option')).toHaveCount(missing ? 2 : 3);
    expect(new URL(page.url()).searchParams.get('release')).toBe(legacy);
  });
}

test('an unknown edition offers the default map and the archive', async ({ page }) => {
  await page.route('**/releases/aliases.json', (route) => route.fulfill({ json: { at: target } }));
  await page.route('**/releases/unknown-edition/manifest.json', (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.goto('/?release=unknown-edition&lens=elevation');
  await expect(page.getByRole('alert')).toHaveText('This map edition could not be found.');
  await expect(
    page.getByRole('combobox', { name: 'Change edition' }).locator('option'),
  ).toHaveCount(4);
  await page.getByRole('link', { name: 'Open the current Austria map' }).click();
  await expect
    .poll(() => page.evaluate(() => window.__atlas))
    .toMatchObject({
      ready: true,
      releaseId: target,
      lens: 'elevation',
    });
  expect(new URL(page.url()).searchParams.get('release')).toBe('at');
});
