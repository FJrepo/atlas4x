import { observeMapPixels } from './first-map-pixels.mjs';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

// Fixed camera centres are projected centres of the Vienna and Linz municipality tiles.
export async function captureScreens(browser, url, out, devices) {
  for (const [device, viewport] of Object.entries(devices))
    for (const theme of ['dark', 'light']) {
      const ctx = await browser.newContext({
        viewport,
        deviceScaleFactor: 1,
        isMobile: device === 'phone',
        hasTouch: device === 'phone',
        locale: 'en-GB',
        reducedMotion: 'reduce',
      });
      try {
        await ctx.addInitScript((t) => localStorage.setItem('atlas4x.theme', t), theme);
        const page = await ctx.newPage();
        const cases = [
          ['terrain', 'lens=terrain'],
          ['population', 'lens=population'],
          ['wien', 'view=4792500,2810252,110'],
          ['linz', 'view=4640000,2805922,110'],
          ['inspector', 'tile=634_649'],
          ['wonders', 'lens=terrain'],
          ['cities', 'lens=terrain'],
          ['tour', ''],
        ];
        for (const [name, query] of cases) {
          if (name === 'tour') await page.addInitScript(observeMapPixels);
          await page.goto(url + (query ? '?' + query : ''));
          await page.locator('.release-details-button').waitFor();
          if (name === 'tour') {
            await page.locator('app-tour-guide .note').waitFor();
            await page.waitForFunction(() => window.firstMapPixels);
          }
          if (name === 'inspector')
            await page
              .locator('app-tile-inspector, [appTileInspector]')
              .first()
              .waitFor({ state: 'attached' });
          if (name === 'wonders' || name === 'cities') {
            await page
              .getByRole('button', { name: name === 'wonders' ? 'Wonders' : 'Cities', exact: true })
              .click();
            await page.getByRole('dialog').waitFor();
            await page
              .locator(name === 'cities' ? '.city-row' : '.record .park app-wonder-picture path')
              .first()
              .waitFor({ state: 'attached' });
          }
          await page.mouse.move(0, 0);
          await page.waitForLoadState('networkidle');
          await delay(600);
          let previous;
          const deadline = Date.now() + 20000;
          while (Date.now() < deadline) {
            const image = await page.screenshot({ animations: 'disabled', scale: 'css' });
            if (previous?.equals(image)) {
              writeFileSync(join(out, [device, theme, name].join('-') + '.png'), image);
              console.log(device, theme, name);
              break;
            }
            previous = image;
            await delay(250);
            if (Date.now() >= deadline) throw new Error('Unsettled screenshot ' + name);
          }
        }
      } finally {
        await ctx.close();
      }
    }
}
