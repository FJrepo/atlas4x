import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import type { WonderFeature } from '../src/app/core/release/wonder-features';

const releaseRoot = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releaseRoot);
const at: string | undefined = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).at
  : undefined;
const wonderFile = new URL(`${at}/tiles/wonder-features.json`, releaseRoot);
const wonders: WonderFeature[] = existsSync(wonderFile)
  ? JSON.parse(readFileSync(wonderFile, 'utf8'))
  : [];
const plant = wonders.find(({ id }) => id === 'curated-zwentendorf');
const screens = process.env['ATLAS_EGG_Z_SCREEN_DIR'];

test.skip(!plant && !screens, 'Requires the published Austria release with Zwentendorf');

async function capture(page: Page, name: string) {
  if (!screens) return;
  mkdirSync(screens, { recursive: true });
  await page.screenshot({ path: join(screens, `${name}.png`), animations: 'disabled' });
}

async function openAtlas(page: Page, theme: 'dark' | 'light', zoom?: number) {
  expect(plant, 'Zwentendorf is required for screenshot evidence').toBeDefined();
  await page.addInitScript((theme) => {
    localStorage.setItem('atlas4x.theme', theme);
    const NativeAudioContext = window.AudioContext;
    window.AudioContext = class extends NativeAudioContext {
      constructor() {
        super();
        const root = document.documentElement;
        root.dataset['eggAudioCreated'] = 'true';
        root.dataset['eggAudioState'] = this.state;
        this.addEventListener('statechange', () => (root.dataset['eggAudioState'] = this.state));
      }
    };
  }, theme);
  const { x, y } = plant!.sites[0];
  await page.goto(`/?release=at${zoom === undefined ? '' : `&view=${x},${y},${zoom}`}`);
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
  await expect(page.locator('app-zwentendorf-egg')).toHaveCount(0);
}

test.describe('Zwentendorf in the desktop night atlas', () => {
  test.use({ locale: 'de-AT', viewport: { width: 1600, height: 1000 } });

  test('clicking Einschalten starts the readout and hum before revealing the slip', async ({
    page,
  }) => {
    await openAtlas(page, 'dark', 48);
    await page.getByRole('button', { name: 'Wunder', exact: true }).click();
    const index = page.getByRole('dialog', { name: 'Wunder', exact: true });
    await index.getByRole('searchbox').fill('Zwentendorf');
    await index.locator('.row-main').filter({ hasText: plant!.name.de }).click();
    const card = page.locator('app-wonder-card').filter({ hasText: plant!.name.de });
    const egg = card.locator('app-zwentendorf-egg');
    const start = egg.getByRole('button', { name: 'Einschalten', exact: true });
    const root = page.locator('html');
    const slip = egg.locator('.slip');
    await expect(start).toBeVisible();
    await expect(slip).toHaveCount(0);
    await expect(root).not.toHaveAttribute('data-egg-audio-created');
    await expect(root).toHaveAttribute('data-theme', 'dark');
    if (screens) {
      await expect
        .poll(() => page.evaluate(() => window.__atlas?.lineIdle && window.__atlas?.labelIdle))
        .toBe(true);
    }
    await capture(page, 'desktop-dark-de-ready');

    await start.click();
    const power = egg.getByTitle('Simulierte Leistung');
    await expect(power).toHaveText(/\d+ MW/);
    await expect(root).toHaveAttribute('data-egg-audio-state', 'running');
    if (screens) await expect(power).toHaveText(/^[2-5]\d\d MW$/);
    await capture(page, 'desktop-dark-de-pulse');

    await expect(slip).toContainText('50,47 % Nein (1.606.777 zu 1.576.709 Stimmen).');
    await expect(slip).toContainText('Strom seit 1978: 0 kWh (gemessen).');
    await expect(root).toHaveAttribute('data-egg-audio-state', 'closed');
    await expect(slip.locator('details')).not.toHaveAttribute('open');
    await capture(page, 'desktop-dark-de-slip');
    await slip.getByText('Quellen', { exact: true }).click();
    await expect(slip.getByRole('link', { name: /Amtliches Endergebnis/ })).toHaveAttribute(
      'href',
      'https://noe.gv.at/noe/Umweltschutz/40JahreVolksabstimmung_Teil1.html',
    );
    await expect(slip).toContainText(
      '49,53 % Ja · 30.068 Stimmen Unterschied · 64,1 % Beteiligung.',
    );
  });
});

test.describe('Zwentendorf on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', hasTouch: true });

  test('keyboard activation reveals the light-theme English slip immediately', async ({ page }) => {
    await openAtlas(page, 'light');
    await page.getByRole('button', { name: 'Wonders', exact: true }).press('Enter');
    const index = page.getByRole('dialog', { name: 'Wonders', exact: true });
    await index.getByRole('searchbox').fill('Zwentendorf');
    const wonder = index.locator('.row-main').filter({ hasText: plant!.name.en });
    await wonder.press('Enter');

    const card = page.locator('app-wonder-card').filter({ hasText: plant!.name.en });
    const egg = card.locator('app-zwentendorf-egg');
    const start = egg.getByRole('button', { name: 'Switch on', exact: true });
    const slip = egg.locator('.slip');
    await expect(start).toBeVisible();
    const details = card.locator(':scope > article > details');
    await expect(details).toHaveAttribute('open', '');
    await details.locator('summary').focus();
    for (const link of await details.getByRole('link').all()) {
      await page.keyboard.press('Tab');
      await expect(link).toBeFocused();
    }
    await page.keyboard.press('Tab');
    await expect(start).toBeFocused();
    await page.keyboard.press('Space');

    await expect(slip).toContainText('50.47% No (1,606,777 to 1,576,709 votes).');
    await expect(slip).toContainText('Status: dormant wonder — guided tours available.');
    await expect(slip).toHaveCSS('animation-name', 'none');
    await expect(egg.getByTitle('Simulated output')).toHaveCount(0);
    await expect(page.locator('html')).not.toHaveAttribute('data-egg-audio-created');
    await expect(start).toBeFocused();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    // With the sticky inspector header (SIDEBAR) the phone sheet shows ~92 % of the slip; its start must be in view.
    await expect(slip).toBeInViewport({ ratio: 0.9 });
    await expect(
      slip.getByText('Referendum of 5 November 1978', { exact: false }),
    ).toBeInViewport();
    await capture(page, 'phone-light-en-slip');

    await page.keyboard.press('Tab');
    await expect(egg.getByRole('checkbox', { name: 'Sound' })).toBeFocused();
    await page.keyboard.press('Tab');
    const sources = slip.locator('summary');
    await expect(sources).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(slip.getByRole('link', { name: 'EVN · Guided tours' })).toBeVisible();
  });
});
