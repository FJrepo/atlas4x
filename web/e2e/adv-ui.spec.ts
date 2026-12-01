import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';

// The topic register uses the published cross-border fixture, including its sparse briefing.
const releases = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', releases);
const fixture: string | undefined = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).fixture
  : undefined;
const screens = process.env['ATLAS_ADV_UI_SCREEN_DIR'];

async function capture(page: Page, name: string) {
  if (!screens) return;
  mkdirSync(screens, { recursive: true });
  await page.screenshot({ path: join(screens, `${name}.png`), animations: 'disabled' });
}

async function openAdvisors(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Advisors', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Advisors', exact: true });
  await expect(panel.locator('.brief').first()).toBeVisible();
  return panel;
}

const box = async (locator: Locator) => (await locator.boundingBox())!;

test.describe('advisor council', () => {
  test.skip(!fixture, 'Requires the published cross-border fixture');

  for (const width of [1600, 390]) {
    test(`topic rows show the first observation and open exclusively at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      const portraits: string[] = [];
      page.on('request', (request) => {
        if (request.url().includes('/assets/advisors/')) portraits.push(request.url());
      });
      await page.goto('/?release=fixture');
      await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
      expect(portraits).toEqual([]);
      const panel = await openAdvisors(page);
      const rows = panel.locator('.topic');
      const first = rows.first();
      const second = rows.nth(1);
      const summary = first.locator('> summary');
      const avatar = summary.locator('.portrait');
      const avatarImage = avatar.locator('img');
      await expect(avatarImage).toHaveAttribute('src', /-256\.webp$/);
      await expect(avatarImage).toHaveAttribute('loading', 'lazy');
      await expect
        .poll(() => avatarImage.evaluate((img) => new DOMMatrix(getComputedStyle(img).transform).a))
        .toBeGreaterThan(1.5);
      await expect(avatar).toHaveCSS('width', width === 390 ? '48px' : '60px');
      await expect(summary.getByRole('img')).toHaveCount(0);
      await expect(summary.locator('.finding')).toContainText(/\S/);
      await expect(panel.locator('.topic[open]')).toHaveCount(0);
      expect(portraits.some((url) => url.endsWith('-512.webp'))).toBe(false);
      await summary.press('Enter');
      await expect(first.locator('.said').first()).toBeVisible();
      const illustration = first.getByRole('img');
      await expect(illustration).toHaveAttribute('src', /-512\.webp$/);
      await expect(illustration).toHaveAccessibleName(/\S/);
      await expect(illustration).toHaveCSS('transform', 'none');
      const art = await box(illustration);
      expect(art.width).toBe(width === 390 ? 120 : 180);
      expect(art.height).toBe(art.width);
      const text = await box(first.locator('.said').first());
      if (width === 390) expect(text.y).toBeGreaterThan(art.y + art.height);
      else expect(text.x).toBeGreaterThan(art.x + art.width);
      await expect(summary.locator('.leading-value')).toHaveText(
        await first.locator('.said strong').first().innerText(),
      );
      await second.locator('> summary').press('Space');
      await expect(first).not.toHaveAttribute('open', '');
      await expect(second).toHaveAttribute('open', '');
      await expect(first.locator('.topic-illustration')).toHaveCount(0);
      await expect(second.getByRole('img')).toBeVisible();
      expect((await box(first)).x).toBe((await box(second)).x);
      expect(
        await panel.locator('.advisor-content').evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBe(0);
      await expect(panel.locator('.fiction')).toBeVisible();
      await capture(page, 'fixture-register-' + width);
    });
  }

  test('a statement scans in seconds: one sentence, the key figure, a rank chip; details on demand', async ({
    page,
  }) => {
    await page.goto('/?release=fixture');
    const panel = await openAdvisors(page);
    await panel.locator('.topic[data-advisor="economy"] > summary').click();
    const bubble = panel.locator('.brief[data-advisor="economy"] .bubble').first();
    const said = (await bubble.locator('.said').textContent())!.trim();
    expect(said).not.toMatch(/municipalities with published figures|reporting municipalities/);
    await expect(bubble.locator('.said strong')).toHaveCount(1);
    expect(said).toContain((await bubble.locator('.said strong').textContent())!);

    const chip = bubble.locator('.chip');
    await expect(chip).toHaveText(
      /^Rank 1 of [\d,]+ municipalities with published figures in Austria$/,
    );
    await expect(chip).toBeVisible();

    // Collapsed: metric name and sources are one click away.
    const more = bubble.getByRole('button', { name: 'Sources' });
    const details = bubble.locator('.details');
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(details).toBeHidden();
    await more.click();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(details).toBeVisible();
    await expect(details).toContainText(
      /Rank 1 of [\d,]+ municipalities with published figures in Austria/,
    );
    await expect(details.getByRole('link').first()).toHaveAttribute('href', /^https?:/);
    await more.click();
    await expect(details).toBeHidden();
  });

  test("keyboard: area, close, reading help, then each bubble's controls with a visible focus ring", async ({
    page,
  }) => {
    await page.goto('/?release=fixture');
    const panel = await openAdvisors(page);
    const select = panel.getByRole('combobox', { name: 'Area' });
    await expect(select).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(panel.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    const help = panel.locator('.reading-help summary');
    await expect(help).toBeFocused();
    await page.keyboard.press('Tab');
    const topic = panel.locator('.topic > summary').first();
    await expect(topic).toBeFocused();
    await topic.press('Enter');
    await page.keyboard.press('Tab');
    const firstBubble = panel.locator('.bubble').first();
    await expect(firstBubble.locator('.place-link')).toBeFocused();
    await page.keyboard.press('Tab');
    const firstMore = firstBubble.getByRole('button', { name: 'Sources' });
    await expect(firstMore).toBeFocused();
    const outline = await firstMore.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).not.toBe('none');
    await page.keyboard.press('Enter');
    await expect(firstMore).toHaveAttribute('aria-expanded', 'true');
    // The opened details come next in the tab order (their source links), then the next statement.
    await page.keyboard.press('Tab');
    await expect(panel.locator('.bubble').first().locator('.details a').first()).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(firstMore).toBeFocused();
    await page.keyboard.press('Space');
    await expect(firstMore).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  });
});
