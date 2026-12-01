import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type {} from '../src/app/app';

// Ratgeber UI on the published Austria release, on desktop and phones.
const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const at: string | undefined = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).at
  : undefined;
const hasExplorer = !!at && existsSync(new URL(`${at}/explorer/catalog.json`, releases));
const hasYields =
  hasExplorer && existsSync(new URL(`${at}/explorer/municipality/yield.food.json`, releases));
const hasVoices =
  !!at && existsSync(new URL(`../../data/voice-packs/${at}/index.json`, import.meta.url));
const screens = process.env['ATLAS_ADV_UI2_SCREEN_DIR'];

async function capture(page: Page, name: string) {
  if (!screens) return;
  mkdirSync(screens, { recursive: true });
  await page.screenshot({ path: join(screens, `${name}.png`), animations: 'disabled' });
}

async function openCouncil(page: Page, german: boolean): Promise<Locator> {
  await page.goto('/?release=at&lang=' + (german ? 'de' : 'en'));
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
  const name = german ? 'Ratgeber' : 'Advisors';
  await page.getByRole('button', { name, exact: true }).click();
  const panel = page.getByRole('dialog', { name, exact: true });
  await expect(panel.locator('.brief').first()).toBeVisible();
  return panel;
}

/** WCAG contrast of an element's text against the nearest opaque background behind it. */
function contrastOf(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    const rgb = (color: string) => {
      const probe = document.createElement('canvas').getContext('2d')!;
      probe.fillStyle = color;
      probe.fillRect(0, 0, 1, 1);
      return [...probe.getImageData(0, 0, 1, 1).data.slice(0, 4)];
    };
    const luminance = ([r, g, b]: number[]) => {
      const channel = (value: number) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    let node: Element | null = element;
    let background = [0, 0, 0, 0];
    while (node && background[3] < 255) {
      background = rgb(getComputedStyle(node).backgroundColor);
      node = node.parentElement;
    }
    const a = luminance(rgb(getComputedStyle(element).color));
    const b = luminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}

test.describe('Ratgeber polish', () => {
  test.skip(!hasExplorer, 'Requires the published Austria release (`at` alias)');

  test('desktop: the council uses the screen and the area is the first control beside the title', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    const panel = await openCouncil(page, true);
    const dialog = (await panel.boundingBox())!;
    expect(dialog.width).toBeGreaterThan(960);
    expect(dialog.width).toBeLessThanOrEqual(1060);

    const select = panel.getByRole('combobox', { name: 'Gebiet' });
    await expect(select).toBeFocused();
    await expect(select).toHaveCSS('outline-width', '2px');
    await page.keyboard.press('Tab');
    await expect(panel.getByRole('button', { name: 'Schließen', exact: true })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(select).toBeFocused();
    const header = (await panel.locator(':scope > header').boundingBox())!;
    const area = (await select.boundingBox())!;
    expect(area.y).toBeGreaterThanOrEqual(header.y);
    expect(area.y + area.height).toBeLessThanOrEqual(header.y + header.height);
    expect(area.height).toBeGreaterThanOrEqual(38);
    const close = (await panel
      .getByRole('button', { name: 'Schließen', exact: true })
      .boundingBox())!;
    expect(area.x + area.width).toBeLessThan(close.x);
    // The atlas behind the council is dimmed and softened.
    const backdrop = await panel.evaluate(
      (element) => getComputedStyle(element, '::backdrop').backdropFilter,
    );
    expect(backdrop).toContain('blur');
    await capture(page, 'council-de-1600');
  });

  test('statements: one quiet labelled voice control, a clear disclosure, no repeated area', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    const panel = await openCouncil(page, true);
    for (const said of await panel.locator('.said').allTextContents()) {
      expect(said).not.toContain('in Österreich');
    }
    await expect(panel.locator('.fiction')).toBeInViewport();
    await panel.locator('.topic[data-advisor="economy"] > summary').click();
    const bubble = panel.locator('.brief[data-advisor="economy"] .bubble').first();
    const voice = bubble.locator('button.voice');
    if (hasVoices) {
      await expect(voice.locator('.ai')).toHaveText('KI-Stimme');
      await expect(voice).toHaveAccessibleName(/^Vorlesen \(Dr\. Gertraud Wimmer\)$/);
      await expect(voice).toHaveAccessibleDescription('KI-Stimme');
      expect(await contrastOf(voice.locator('.ai'))).toBeGreaterThanOrEqual(7);
      // Secondary: no accent fill on the control or its icon.
      const accent = await panel.evaluate((element) =>
        getComputedStyle(element).getPropertyValue('--accent').trim(),
      );
      const colours = await voice.evaluate((element) => ({
        background: getComputedStyle(element).backgroundColor,
        icon: getComputedStyle(element.querySelector('.icon')!).backgroundColor,
      }));
      expect(colours.background).toBe('rgba(0, 0, 0, 0)');
      expect(colours.icon).toBe('rgba(0, 0, 0, 0)');
      expect(accent).not.toBe('');
    }

    const more = bubble.getByRole('button', { name: 'Quellen' });
    await expect(more).toHaveText('Quellen');
    const caret = more.locator('.caret');
    await expect(caret).toHaveCSS('transition-duration', '0.15s');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(caret).toHaveCSS('transition-duration', '0s');
    const closed = await caret.evaluate((element) => getComputedStyle(element).transform);
    await more.click();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect
      .poll(() => caret.evaluate((element) => getComputedStyle(element).transform))
      .not.toBe(closed);

    const details = bubble.locator('.details');
    await expect(details.locator('.primary').getByRole('link')).toHaveText('Eurostat');
    await expect(details.locator('.method')).toContainText('Grenzen & Methode');
    await expect(details.locator('.method').getByRole('link', { name: 'GHSL' })).toBeVisible();
    await expect(details.getByRole('link')).toHaveCount(3);
    const further = details.locator('.further-sources');
    const extra = further.locator('summary');
    // The GDP statement's further sources follow the edition's inputs (at-2026.13 adds AEST and Natural Earth).
    await expect(extra).toHaveText(/^\s*Weitere Quellen \(\d+\)\s*$/);
    const count = Number((await extra.textContent())!.match(/\((\d+)\)/)![1]);
    await expect(further.getByRole('link')).toHaveCount(0);
    await extra.press('Enter');
    await expect(further.getByRole('link')).toHaveCount(count);
    await expect(further.getByRole('link', { name: 'OpenStreetMap' })).toBeVisible();
    await expect(details.getByRole('link', { name: /Swiss|GISCO|Eurostat 2021/ })).toHaveCount(0);
    await expect(details.getByRole('link', { name: 'Eurostat', exact: true })).toHaveCount(1);

    // Secondary text reads clearly: advisor title, chip, disclosure and source link.
    for (const element of [
      panel.locator('.brief[data-advisor="economy"] .speaker-name'),
      bubble.locator('.chip'),
      more,
      details.locator('.method a').first(),
    ]) {
      expect(await contrastOf(element)).toBeGreaterThanOrEqual(7);
    }
  });

  for (const lang of ['de', 'en'] as const) {
    test(`the highest unemployment rate is an order, not a placing · ${lang}`, async ({ page }) => {
      const german = lang === 'de';
      const panel = await openCouncil(page, german);
      await panel.locator('.topic[data-advisor="work"] > summary').click();
      const rate = panel.locator('.bubble[data-metric="unemployment.aest"]');
      test.skip(!(await rate.count()), 'No unemployment statement in this release');
      const chip = rate.locator('.chip');
      await expect(chip).toHaveAttribute(
        'title',
        german ? /^Höchster Wert von [\d.]+ Gemeinden/ : /^Highest of [\d,]+ municipalities/,
      );
      await expect(
        panel.locator('.topic[open] .chip', { hasText: /Rang|Rank/ }).first(),
      ).toBeVisible();
    });
  }

  test('the yields note names the six yields, explains pips and opens the yields map view', async ({
    page,
  }) => {
    test.skip(!hasYields, 'Requires an Austria release with yields');
    await page.setViewportSize({ width: 1600, height: 1000 });
    const panel = await openCouncil(page, false);
    const note = panel.locator('.yield-line');
    await expect(note.locator('.yield-legend li')).toHaveText([
      'Food',
      'Production',
      'Gold',
      'Science',
      'Culture',
      'Tourism',
    ]);
    const help = note;
    const summary = help.locator('summary');
    const explanation = help.locator('.reading-note');

    const mapLink = note.getByRole('button', { name: 'Yields on the map' });
    await expect(summary).toContainText('How to read');
    await expect(explanation).toBeHidden();
    await expect(mapLink).toBeHidden();
    await summary.focus();
    await page.keyboard.press('Enter');
    await expect(explanation).toBeVisible();
    await expect(explanation).toContainText(/proportional to the area|covers the largest share/);
    await expect(explanation).toContainText('municipalities with data');
    await expect(explanation).toContainText('Yield pips are game scores.');
    await mapLink.click();
    await expect(panel).toBeHidden();
    await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe('yields');
    await expect(page.getByRole('button', { name: 'Advisors', exact: true })).toBeFocused();
  });

  test('the bubble footers stay on one line with the real voice clips at 1280 px', async ({
    page,
  }) => {
    test.skip(!hasVoices, 'Requires the installed Austria voice pack');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.addInitScript(() => localStorage.setItem('atlas4x.theme', 'light'));
    const panel = await openCouncil(page, true);
    await panel.locator('.topic[data-advisor="economy"] > summary').click();
    const gdp = panel.locator('.bubble[data-metric="gdp.total"]');
    await expect(gdp.locator('button.voice')).toBeVisible();
    const more = gdp.getByRole('button', { name: 'Quellen', exact: true });
    await expect(more).toHaveText('Quellen');
    const wrapping = await panel
      .locator('.meta')
      .evaluateAll((rows) =>
        rows
          .filter(
            (row) => row.getBoundingClientRect().height > 32 || row.scrollWidth > row.clientWidth,
          )
          .map((row) => row.closest('.bubble')?.getAttribute('data-metric')),
      );
    expect(wrapping).toEqual([]);
  });

  for (const language of ['de', 'en'] as const) {
    test(`phone: both education statements retain readable ranks and 44 px actions · ${language}`, async ({
      page,
    }) => {
      const german = language === 'de';
      await page.setViewportSize({ width: 390, height: 844 });
      const panel = await openCouncil(page, german);
      const title = (await panel
        .getByRole('heading', { name: german ? 'Ratgeber' : 'Advisors' })
        .boundingBox())!;
      const close = (await panel
        .getByRole('button', { name: german ? 'Schließen' : 'Close' })
        .boundingBox())!;
      const select = panel.getByRole('combobox', { name: german ? 'Gebiet' : 'Area' });
      const area = (await select.boundingBox())!;
      expect(Math.abs(close.y + close.height / 2 - (title.y + title.height / 2))).toBeLessThan(12);
      expect(area.y).toBeGreaterThan(title.y + title.height - 1);
      expect(area.width).toBeGreaterThan(250);
      await expect(select).toBeFocused();
      await expect(select).toHaveCSS('outline-style', 'solid');
      await page.keyboard.press('Shift+Tab');
      await expect(
        panel.getByRole('button', { name: german ? 'Schließen' : 'Close', exact: true }),
      ).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(select).toBeFocused();
      await expect(select).toHaveCSS('outline-style', 'solid');
      await expect(select).toHaveCSS('outline-width', '2px');
      await expect(select).toHaveCSS('outline-color', 'rgb(255, 209, 102)');

      const scroll = panel.locator('.advisor-content');
      const education = panel.locator('.topic[data-advisor="education"]');
      const work = panel.locator('.topic[data-advisor="work"]');
      await expect(education.locator('> summary')).toContainText('Gießhübl');
      await expect(education.locator('> summary')).toBeInViewport();
      await education.locator('> summary').click();
      await expect(education.getByRole('img')).toHaveAccessibleName(
        german
          ? 'Lehrerin mit Kreide und Globus vor einem Schulgebäude'
          : 'Teacher with chalk and a globe in front of a school',
      );
      await expect(education.locator('.bubble')).toHaveCount(2);
      for (const statement of await education.locator('.bubble').all()) {
        const rank = statement.locator('.comparison-fact');
        await expect(rank).toHaveText(
          german ? /^Rang 1 von 2.092 Gemeinden/ : /^Rank 1 of 2,092 municipalities/,
        );
        await expect(rank).toBeVisible();
        const actions = statement.locator('button');
        for (const action of await actions.all()) {
          const target = (await action.boundingBox())!;
          expect(target.height).toBeGreaterThanOrEqual(44);
          expect(target.width).toBeGreaterThanOrEqual(44);
        }
      }
      await capture(page, `register-${language}-390`);
      await work.locator('> summary').click();
      await expect(education).not.toHaveAttribute('open', '');
      const rate = work.locator('.bubble[data-metric="unemployment.aest"]');
      await expect(rate.locator('.comparison-fact')).toHaveText(
        german ? /^Höchster Wert von [\d.]+ Gemeinden/ : /^Highest of [\d,]+ municipalities/,
      );
      await rate.locator('.more').click();
      await expect(rate.locator('.details')).toBeVisible();
      await select.selectOption({ label: 'Tirol' });
      await expect(panel.locator('.topic[open]')).toHaveCount(0);
      await work.locator('> summary').click();
      await expect(rate.locator('.details')).toBeHidden();
      await page.setViewportSize({ width: 320, height: 844 });
      expect(await scroll.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    });
  }
});
