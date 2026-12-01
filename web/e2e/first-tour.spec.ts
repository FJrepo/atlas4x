import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { center, RADIUS, WIDTH } from '../src/app/core/grid/grid';
import { RIESENRAD_ID } from '../src/app/eggs/riesenrad-id';
import type { ScreenArea } from '../src/app/map/place-labels';

const root = new URL('../../data/releases/', import.meta.url);
const aliases = new URL('aliases.json', root);
const edition = existsSync(aliases) && JSON.parse(readFileSync(aliases, 'utf8')).at;
const austria = edition && existsSync(new URL(edition + '/explorer/catalog.json', root));
const guide = (page: Page) => page.locator('app-tour-guide');
const primary = (page: Page) => guide(page).locator('.primary');
const key = 'atlas4x.firstTour.v1';

test('first frame, deliberate dismissal and help replay', async ({ page }) => {
  await page.goto('/?lang=en');
  await expect(guide(page).getByRole('heading')).toHaveText('How far can Vienna see?');
  await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await guide(page).getByRole('button', { name: 'Explore freely' }).click();
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe('dismissed');
  await page.goto('/?lang=en');
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
  await expect(guide(page)).toHaveCount(0);
  const help = page.getByRole('button', { name: 'Help', exact: true }).first();
  await help.click();
  await page.getByRole('button', { name: '90-second tour' }).click();
  await expect(guide(page).locator('h2')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(help).toBeFocused();
});

test('keyboard completes all five stops and the model with reduced motion', async ({ page }) => {
  test.skip(!austria, 'Requires Austrian geography');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?lang=en');
  await expect(primary(page)).toBeVisible();
  for (
    let i = 0;
    i < 60 && !(await primary(page).evaluate((el) => el === document.activeElement));
    i++
  )
    await page.keyboard.press('Tab');
  await expect(primary(page)).toBeFocused();
  const spin: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('riesenrad-spin')) spin.push(r.url());
  });
  for (const title of [
    'Where Austria lives',
    'One tile in Vienna',
    'The whole city',
    'A wonder in the Prater',
    'From the top cabin',
    'A voice for Austria',
  ]) {
    await page.keyboard.press('Enter');
    await expect(guide(page).locator('h2')).toHaveText(title);
    await expect(guide(page).locator('h2')).toBeFocused();
    if (title === 'One tile in Vienna') {
      await expect(page.locator('.active-lens-reading')).toContainText(
        '≈ 343,171 people in this tile',
      );
      await expect(guide(page)).not.toContainText('343,171');
      await expect(page.locator('.tile-profile')).toHaveCount(0);
    }
    if (title === 'The whole city')
      await expect(page.locator('.city-body .population')).toContainText('2,040,914');
    if (title !== 'A voice for Austria') {
      await page.keyboard.press('Tab');
      await expect(primary(page)).toBeFocused();
    }
  }
  expect(spin).toEqual([]);
  await expect(page.locator('app-tour-story .said')).toBeVisible();
  await expect(primary(page)).toHaveCount(0);
  await guide(page).getByRole('button', { name: 'End tour', exact: true }).press('Space');
  await expect(guide(page)).toHaveCount(0);
  await expect(page.locator('.map-canvas')).toBeFocused();
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe('done');
  await page.goto('/?lang=en');
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
  await expect(guide(page)).toHaveCount(0);
});

test('deep links win, including a location opened with demo', async ({ page }) => {
  await page.goto('/?demo&release=mock-0.1&lens=population&lang=en');
  await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
  await expect(guide(page)).toHaveCount(0);
});
test('blocked storage still permits dismissal and help replay', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get: () => {
        throw new DOMException('Denied', 'SecurityError');
      },
    });
  });
  await page.goto('/?lang=en');
  await primary(page).click();
  await guide(page).getByRole('button', { name: 'End tour' }).click();
  await page.keyboard.press('?');
  await page.getByRole('button', { name: '90-second tour' }).click();
  await expect(primary(page)).toBeVisible();
});

test('presentation waits, offers free station selection and pauses on map input', async ({
  page,
}) => {
  await page.goto('/?demo&lang=en');
  const stations = guide(page).getByRole('navigation');
  await expect(stations.getByRole('button')).toHaveCount(6);
  await expect(stations.getByRole('button', { name: 'Intro', exact: true })).toHaveAttribute(
    'aria-current',
    'step',
  );
  await stations.getByRole('button', { name: /Stop 1 of 5/ }).click();
  await expect(guide(page).locator('.eyebrow')).toHaveText('Stop 1 of 5');
  await stations.getByRole('button', { name: 'Intro', exact: true }).click();
  await expect(guide(page).locator('h2')).toHaveText('How far can Vienna see?');
  await guide(page)
    .getByRole('button', { name: /Stop 2 of 5/ })
    .click();
  // Deliver the last movement and release together so a fast drag can trigger inertia
  // even when the software renderer slows down Playwright's individual mouse commands.
  const { before, released } = await page.locator('.map-canvas canvas').evaluate(async (canvas) => {
    const snapshot = () => ({
      view: window.__atlas!.view,
      selected: window.__atlas!.selected,
      entries: history.length,
    });
    const pointer = (type: string, clientX: number, clientY: number) =>
      canvas.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerType: 'mouse',
          pointerId: 1,
          isPrimary: true,
          buttons: type === 'pointerup' ? 0 : 1,
          clientX,
          clientY,
        }),
      );
    const before = snapshot();
    pointer('pointerdown', 700, 475);
    pointer('pointermove', 688, 478);
    await new Promise((resolve) => setTimeout(resolve, 10));
    pointer('pointermove', 640, 490);
    pointer('pointerup', 640, 490);
    return { before, released: snapshot() };
  });
  if (austria) expect(released.view).not.toEqual(before.view);
  expect(released.selected).toBe(before.selected);
  expect(released.entries).toBe(before.entries);
  const resume = guide(page).getByRole('button', { name: 'Resume tour · 2/5' });
  await expect(resume).toBeVisible();
  await resume.click();
  await expect(guide(page).locator('h2')).toHaveText('One tile in Vienna');
  const resumedView = await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return window.__atlas!.view;
  });
  expect(resumedView).toEqual(released.view);
  await guide(page)
    .getByRole('button', { name: /Stop 5 of 5/ })
    .click();
  await guide(page).getByRole('button', { name: 'End presentation' }).click();
  expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe(null);
});
test('narrow enlarged type keeps an expandable entry and reachable actions', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 650 });
  await page.goto('/?demo&lang=de');
  await page.addStyleTag({ content: 'html{font-size:200%}' });
  await guide(page).locator('.compact').click();
  await primary(page).click();
  await expect(guide(page).locator('.eyebrow')).toHaveText('Station 1 von 5');
  await guide(page).getByRole('button', { name: 'Präsentation beenden' }).click();
  await expect(guide(page)).toHaveCount(0);
});

const captures = process.env['ATLAS_TOUR_SCREEN_DIR'];
const presenter = {
  de: {
    actions: [
      'Bevölkerung zeigen',
      'Wien näher ansehen',
      'Stadtprofil öffnen',
      'Zum Riesenrad',
      'Sicht vom Riesenrad berechnen',
      'Ratgeber öffnen',
    ],
    intro: 'Start',
    help: 'Hilfe',
    options: 'Atlas-Optionen',
    replay: '90-Sekunden-Tour',
    done: 'Tour beenden',
    endDemo: 'Präsentation beenden',
    voice: 'Vorlesen',
    sources: 'Methode & Quellen: Bevölkerung',
  },
  en: {
    actions: [
      'Show population',
      'Look closer at Vienna',
      'Open city profile',
      'Go to the Ferris wheel',
      'Calculate visibility from the wheel',
      'Open Advisors',
    ],
    intro: 'Intro',
    help: 'Help',
    options: 'Atlas options',
    replay: '90-second tour',
    done: 'End tour',
    endDemo: 'End presentation',
    voice: 'Read aloud',
    sources: 'Method & sources: Population',
  },
} as const;

const overlaps = (a: ScreenArea, b: ScreenArea) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

async function mapFrame(page: Page) {
  return page.evaluate((wheelId) => {
    const box = (el: Element) => el.getBoundingClientRect().toJSON() as DOMRect;
    return {
      view: window.__atlas!.view!,
      canvas: box(document.querySelector('.map-canvas')!),
      blockers: Array.from(
        document.querySelectorAll(
          '.note, .map-tools, .map-meta .legend, .inspector, .bottom-bar, .edition-notice',
        ),
        box,
      ).filter(({ width, height }) => width > 0 && height > 0),
      wheel: window.__atlas!.visibleLandmarks.find(({ wonderId }) => wonderId === wheelId),
      banners: window.__atlas!.visiblePlaceTargets.flatMap(({ text, chips }) => [
        text,
        ...(chips ?? []),
      ]),
    };
  }, RIESENRAD_ID);
}

async function checkPlayback(page: Page, lang: 'de' | 'en', label: string) {
  const pack = new URL('../../data/voice-packs/' + edition + '/index.json', import.meta.url);
  if (!existsSync(pack)) return;
  const { clips } = JSON.parse(readFileSync(pack, 'utf8'));
  const voice = page.locator('app-tour-story .voice');
  await expect(voice).toContainText(label);
  await expect(voice).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      const progress = () => {
        if (this.currentTime <= 0) return;
        document.documentElement.dataset['tourClip'] = this.currentSrc;
        this.removeEventListener('timeupdate', progress);
      };
      this.addEventListener('timeupdate', progress);
      return play.call(this);
    };
  });
  await expect(page.locator('html')).not.toHaveAttribute('data-tour-clip');
  await voice.click();
  await expect(page.locator('html')).toHaveAttribute(
    'data-tour-clip',
    /\/clips\/[a-f0-9]{64}\.opus$/,
  );
  const filename = (await page.locator('html').getAttribute('data-tour-clip'))!.split('/').pop()!;
  const clip = clips[filename.replace('.opus', '')];
  expect(clip).toMatchObject({
    language: lang,
    advisor: 'people',
    scope: 'AT',
    metric: 'pop.total',
  });
  console.log(`Tour audio ${lang}: ${filename} ${clip.seconds}s (${clip.provenance?.voice})`);
}

for (const mode of ['tour', 'demo'])
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ])
    for (const lang of ['de', 'en'] as const)
      for (const theme of ['dark', 'light']) {
        test(`station plates ${mode} ${width} ${lang} ${theme}`, async ({ page }) => {
          test.skip(!captures || !austria, 'Opt-in release screenshot matrix');
          test.setTimeout(120000);
          const copy = presenter[lang];
          await page.setViewportSize({ width, height });
          await page.emulateMedia({ reducedMotion: 'reduce' });
          await page.addInitScript((t) => localStorage.setItem('atlas4x.theme', t), theme);
          await page.goto('/?lang=' + lang + (mode === 'demo' ? '&demo' : ''));
          const snap = async (label: string) => {
            await expect
              .poll(
                () => page.evaluate(() => window.__atlas?.lineIdle && window.__atlas.labelIdle),
                { timeout: 20000 },
              )
              .toBe(true);
            await page.screenshot({
              path: join(captures!, [mode, width, lang, theme, label].join('-') + '.png'),
              scale: 'css',
            });
          };
          await expect(primary(page)).toBeVisible();
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
          await expect.poll(() => page.evaluate(() => window.__atlas?.releaseId)).toBe(edition);
          const stations = guide(page).getByRole('navigation');
          if (mode === 'demo') {
            await expect(stations.getByRole('button', { name: copy.intro })).toBeVisible();
          }
          await snap('0-arrival');
          const arrivalZoom = await page.evaluate(() => window.__atlas!.view!.zoom);
          for (const [index, label] of [
            '1-population',
            '2-field',
            '3-city',
            '4-wheel',
            '4-view',
            '5-advisor',
          ].entries()) {
            await expect(primary(page)).toHaveText(copy.actions[index]);
            await primary(page).click();
            if (label === '1-population') await expect(guide(page).locator('.scale')).toBeVisible();
            if (label === '2-field')
              await expect(page.locator('.active-lens-reading')).toContainText('≈');
            if (label === '3-city') await expect(page.locator('.city-title h2')).toHaveText('Wien');
            if (label === '4-wheel')
              await expect(page.locator('app-wonder-picture .sprite')).toBeVisible();
            if (label === '4-view') {
              await expect(page.locator('.distance')).toContainText('km');
              await expect(page.locator('.viewshed path')).toBeVisible();
            }
            if (label === '5-advisor') {
              await expect(page.locator('app-tour-story .said')).toBeVisible();
              await page
                .locator('app-tour-story .portrait img')
                .evaluate((img) => (img as HTMLImageElement).decode());
              if (
                existsSync(
                  new URL('../../data/voice-packs/' + edition + '/index.json', import.meta.url),
                )
              )
                await expect(page.locator('app-tour-story .voice')).toBeVisible();
            }
            await snap(label);
            if (label === '1-population' && width === 1440) {
              // The desktop intro and population view should show Austria at a comparable scale.
              const overviewZoom = await page.evaluate(() => window.__atlas!.view!.zoom);
              expect(arrivalZoom).toBeGreaterThanOrEqual(0.8 * overviewZoom);
            }
            if (label === '2-field') {
              const { view, canvas, blockers, banners } = await mapFrame(page);
              const [x, y] = center(634, 649);
              const zoom = view.zoom / WIDTH;
              const cx = canvas.left + canvas.width / 2 + (x - view.x) * zoom;
              const cy = canvas.top + canvas.height / 2 - (y - view.y) * zoom;
              const tile = {
                left: cx - view.zoom / 2,
                right: cx + view.zoom / 2,
                top: cy - RADIUS * zoom,
                bottom: cy + RADIUS * zoom,
              };
              expect(blockers.filter((box) => overlaps(tile, box))).toEqual([]);
              expect(banners.filter((box) => overlaps(tile, box))).toEqual([]);
              await expect(page.locator('.tile-key')).toHaveText('634_649');
              const method = page.getByRole('button', { name: copy.sources, exact: true }).first();
              await method.click();
              await expect(method).toHaveAttribute('aria-expanded', 'true');
              await method.click();
            }
            if (label === '4-wheel') {
              const { wheel, blockers, banners } = await mapFrame(page);
              expect(wheel?.wonderId).toBe(RIESENRAD_ID);
              expect(blockers.filter((box) => overlaps(wheel!.box, box))).toEqual([]);
              expect(banners.filter((box) => overlaps(wheel!.box, box))).toEqual([]);
            }
            if (label === '4-view') {
              const { blockers } = await mapFrame(page);
              const result = await page
                .locator('.viewshed path')
                .evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
              expect(result.width).toBeGreaterThan(0);
              expect(blockers.filter((box) => overlaps(result, box))).toEqual([]);
            }
            if (label === '5-advisor') await checkPlayback(page, lang, copy.voice);
          }
          await guide(page)
            .getByRole('button', { name: mode === 'demo' ? copy.endDemo : copy.done, exact: true })
            .click();
          await expect(guide(page)).toHaveCount(0);
          if (mode === 'tour') {
            await page.goto('/?lang=' + lang);
            await expect.poll(() => page.evaluate(() => window.__atlas?.ready)).toBe(true);
            await expect(guide(page)).toHaveCount(0);
            if (width === 390)
              await page.getByRole('button', { name: copy.options, exact: true }).click();
            await page.getByRole('button', { name: copy.help, exact: true }).click();
            await page.getByRole('button', { name: copy.replay, exact: true }).click();
            await expect(primary(page)).toHaveText(copy.actions[0]);
            await snap('replay');
          }
        });
      }

test('missing geography can be skipped without inventing a tile, city or sightline', async ({
  page,
}) => {
  await page.goto('/?demo&release=mock-0.1&lang=en');
  for (const stop of [2, 3, 4]) {
    await guide(page)
      .getByRole('button', { name: new RegExp('Stop ' + stop + ' of 5') })
      .click();
    await expect(guide(page)).toContainText('No value is available in this edition.');
  }
  await expect(
    guide(page).getByRole('button', { name: 'Calculate visibility from the wheel' }),
  ).toHaveCount(0);
  await primary(page).click();
  await expect(guide(page).getByRole('button', { name: 'End presentation' })).toBeVisible();
});

test('a missing voice pack leaves the country statement and its rank readable', async ({
  page,
}) => {
  test.skip(!austria, 'Requires an Austrian release');
  await page.route('**/voice-packs/**', (r) => r.fulfill({ status: 404, body: '' }));
  await page.goto('/?demo&lang=en');
  await guide(page)
    .getByRole('button', { name: /Stop 5 of 5/ })
    .click();
  const story = page.locator('app-tour-story');
  await expect(story.locator('.said')).toContainText('Wien');
  await expect(story.locator('.chip')).toBeVisible();
  await expect(story.locator('.voice')).toHaveCount(0);
  await story.getByRole('button', { name: 'All advisors' }).click();
  await expect(page.locator('app-advisors-panel dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(guide(page).getByRole('button', { name: 'Resume tour · 5/5' })).toBeVisible();
});

for (const [width, theme] of [
  [1440, 'dark'],
  [390, 'light'],
] as const) {
  test(`guide and presentation station accessibility at ${width}px`, async ({ page }) => {
    test.skip(!austria, 'Requires Austrian geography');
    test.setTimeout(120000);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.addInitScript((t) => localStorage.setItem('atlas4x.theme', t), theme);
    await page.goto('/?demo&lang=de');
    const steps = guide(page).getByRole('navigation').getByRole('button');
    await expect(primary(page)).toBeVisible();
    for (const n of [0, 1, 2, 3, 4, 5]) {
      if (n) await steps.nth(n).click();
      if (n === 3 && width === 390) {
        const profile = page.locator('.city-drawer');
        await expect(
          profile.getByText('geschätzt aus regionalem BIP', { exact: true }),
        ).toBeInViewport({ ratio: 1 });
        const note = (await guide(page).locator('.note').boundingBox())!;
        const sheet = (await profile.boundingBox())!;
        expect(sheet.y - (note.y + note.height)).toBeGreaterThan(100);
      }
      if (n === 5) await expect(page.locator('app-tour-story .said')).toBeVisible();
      const scan = new AxeBuilder({ page })
        .include('app-tour-guide')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']);
      if (n >= 4) scan.include('app-tour-story');
      expect((await scan.analyze()).violations).toEqual([]);
    }
  });
}
