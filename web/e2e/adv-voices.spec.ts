import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// Advisor portraits and the optional voice pack, on the published cross-border fixture.
const aliases = new URL('../../data/releases/aliases.json', import.meta.url);
const fixture: string | undefined = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).fixture
  : undefined;

const key = (language: string, advisor: string, text: string) =>
  createHash('sha256').update(`${language}\n${advisor}\n${text}`).digest('hex');

/** Half a second of silence as WAV, served in place of an Opus clip. */
function silence(): Buffer {
  const rate = 8000;
  const samples = rate / 2;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  return wav;
}

async function openAdvisors(page: Page) {
  await page.goto('/?release=fixture');
  await page.getByRole('button', { name: 'Advisors', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Advisors', exact: true });
  await expect(panel.locator('.brief').first()).toBeVisible();
  return panel;
}

/** Serves a voice pack whose index holds the given keys; returns the release id the app asked for. */
async function servePack(page: Page, keys: string[]) {
  const requested: string[] = [];
  await page.route('**/voice-packs/*/index.json', async (route) => {
    const release = decodeURIComponent(new URL(route.request().url()).pathname.split('/')[2]);
    requested.push(release);
    await route.fulfill({
      json: {
        formatVersion: 1,
        releaseId: release,
        clips: Object.fromEntries(keys.map((k) => [k, { file: `clips/${k}.opus` }])),
      },
    });
  });
  await page.route('**/voice-packs/*/clips/*.opus', (route) =>
    route.fulfill({ body: silence(), contentType: 'audio/wav' }),
  );
  return requested;
}

test.describe('advisor portraits and voices', () => {
  test.skip(!fixture, 'Requires the published cross-border fixture');

  test('cards show the advisor portrait, name and title, and the fiction note', async ({
    page,
  }) => {
    const panel = await openAdvisors(page);
    const card = panel.locator('.brief[data-advisor="economy"]');
    await expect(card.locator('summary')).toContainText('Economy');
    await card.locator('summary').click();
    const avatar = card.locator('summary .portrait img');
    await expect(avatar).toHaveAttribute('src', /assets\/advisors\/economy-256\.webp$/);
    await expect(card.locator('.speaker-name')).toContainText('Senior ministry official');
    await expect
      .poll(() => avatar.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    await expect(
      panel.getByText('Fictional advisors · AI-generated portraits and voices', { exact: false }),
    ).toBeVisible();
    // Without a voice pack (none is published for the fixture) nothing offers to read aloud.
    await expect(panel.locator('button.voice')).toHaveCount(0);
  });

  test('keeps the written cards usable when SubtleCrypto is unavailable', async ({ page }) => {
    const errors: Error[] = [];
    page.on('pageerror', (error) => errors.push(error));
    await page.addInitScript(() => {
      Object.defineProperty(window.crypto, 'subtle', { value: undefined });
    });
    await servePack(page, ['a'.repeat(64)]);
    const pack = page.waitForResponse('**/voice-packs/*/index.json');
    const panel = await openAdvisors(page);
    expect((await pack).ok()).toBe(true);
    await expect(panel.locator('button.voice')).toHaveCount(0);
    await panel.locator('.topic > summary').first().click();
    await panel.getByRole('button', { name: 'Sources' }).first().click();
    expect(errors).toEqual([]);
  });

  test('▶ appears only where a clip matches the exact text; one keyboard-operable clip at a time', async ({
    page,
  }) => {
    const panel = await openAdvisors(page);
    const cards = panel.locator('.brief');
    const first = cards.nth(0);
    const second = cards.nth(1);
    const firstAdvisor = (await first.getAttribute('data-advisor'))!;
    const secondAdvisor = (await second.getAttribute('data-advisor'))!;
    // Clips speak the full sentence (the bubble shows it without the rank clause that its chip carries).
    const firstText = (await first.locator('li.bubble').first().getAttribute('data-spoken'))!;
    const secondText = (await second.locator('li.bubble').first().getAttribute('data-spoken'))!;
    expect(firstText).toContain(
      (await first.locator('.said').first().locator('strong').textContent())!,
    );

    // A fresh page: the index is fetched once, when the Advisors panel opens.
    const requested = await servePack(page, [
      key('en', firstAdvisor, firstText),
      key('en', secondAdvisor, secondText + ' '), // stale text: no button
      key('de', secondAdvisor, secondText), // other language: no button
    ]);
    await page.reload();
    expect(requested).toHaveLength(0);
    await page.getByRole('button', { name: 'Advisors', exact: true }).click();
    await expect(panel.locator('.brief').first()).toBeVisible();
    await expect(panel.locator('button.voice')).toHaveCount(1);
    expect(requested).toHaveLength(1);
    await first.locator('> summary').click();
    const play = first.locator('button.voice');
    await expect(play).toBeVisible();
    await expect(play).toHaveAttribute('aria-pressed', 'false');
    await expect(play.locator('.ai')).toHaveText('AI voice');
    await expect(play).toHaveAccessibleName(/^Read aloud \(.+\)$/);
    await expect(play).toHaveAccessibleDescription('AI voice');
    await expect(second.locator('button.voice')).toHaveCount(0);

    await play.focus();
    await page.keyboard.press('Enter');
    await expect(play).toHaveAttribute('aria-pressed', 'true');
    await expect(play).toHaveAccessibleName('Stop');
    await expect(play).toHaveAccessibleDescription('AI voice');
    await page.keyboard.press('Space');
    await expect(play).toHaveAttribute('aria-pressed', 'false');

    // Switching to German: the clip keys are per language, so the English clip no longer matches.
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'DE · Deutsch', exact: true }).click();
    await page.getByRole('button', { name: 'Ratgeber', exact: true }).click();
    const german = page.getByRole('dialog', { name: 'Ratgeber', exact: true });
    await expect(german.locator('.brief').first()).toBeVisible();
    await expect(german.locator('button.voice')).toHaveCount(0);
  });
});

test('the matching voice returns after an interrupted pack index', async ({ page }) => {
  test.skip(!fixture, 'Requires the published cross-border fixture');
  const panel = await openAdvisors(page);
  const card = panel.locator('.brief').first();
  const advisor = (await card.getAttribute('data-advisor'))!;
  const text = (await card.locator('li.bubble').first().getAttribute('data-spoken'))!;
  const requested = await servePack(page, [key('en', advisor, text)]);
  let interrupted = false;
  await page.route(
    '**/voice-packs/*/index.json',
    async (route) => {
      interrupted = true;
      await route.abort();
    },
    { times: 1 },
  );
  await page.reload();
  await page.getByRole('button', { name: 'Advisors', exact: true }).click();
  await expect(panel.locator('button.voice')).toHaveCount(1);
  expect(interrupted).toBe(true);
  expect(requested).toHaveLength(1);
});
