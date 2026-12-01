// Run from the repository root (see docs/brand/README.md).
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';

const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))(
  'playwright',
);
const edition = 'at-2026.16+rules-0.4.1.r3-public';
const evidence = 'data/evidence/social-cards';
await mkdir(evidence, { recursive: true });
const port = execFileSync('scripts/worktree-env.sh', ['--e2e-port'], { encoding: 'utf8' }).trim();
const server = spawn(process.execPath, ['web/scripts/serve-e2e.mjs', port], {
  stdio: ['ignore', 'pipe', 'inherit'],
});
const stopped = once(server, 'exit');
let browser;
try {
  const output = createInterface({ input: server.stdout });
  const ready = await Promise.race([once(output, 'line'), stopped]);
  if (!String(ready[0]).startsWith('Serving E2E at ')) throw new Error('Capture server failed.');
  browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  for (const language of ['en', 'de']) {
    const page = await browser.newPage({
      locale: language,
      colorScheme: 'dark',
      reducedMotion: 'reduce',
      viewport: { width: 1400, height: 860 },
      deviceScaleFactor: 2,
    });
    await page.addInitScript(() => {
      localStorage.setItem('atlas4x.firstTour.v1', 'dismissed');
      localStorage.setItem('atlas4x.theme', 'dark');
    });
    const query = new URLSearchParams({
      release: edition,
      lang: language,
      lens: 'terrain',
      wonders: '0',
    });
    await page.goto(`http://127.0.0.1:${port}/?${query}`);
    const fit = page.getByRole('button', {
      name: language === 'en' ? 'Show the whole map' : 'Gesamte Karte anzeigen',
    });
    const legend = page.locator('.dock-legend, button.legend-heading');
    if ((await legend.getAttribute('aria-expanded')) === 'true') await legend.click();
    await fit.click();
    await page.mouse.move(0, 0);
    // Keep the fitted camera and the app's own decluttering, then expose only Pixi's canvas.
    await page.addStyleTag({
      content:
        'body * { visibility: hidden !important } .map-canvas canvas { visibility: visible !important }',
    });
    await page.waitForFunction(
      ({ edition, language }) => {
        const map = window.__atlas;
        return (
          document.documentElement.lang === language &&
          map?.ready &&
          map.releaseId === edition &&
          map.theme === 'dark' &&
          map.lens === 'terrain' &&
          map.labelIdle &&
          map.lineIdle &&
          map.visibleBanners.includes('Wien') &&
          map.relief?.idle
        );
      },
      { edition, language },
      { timeout: 60000 },
    );
    const state = await page.evaluate(() => {
      const { releaseId, view, viewport, visiblePlaceTargets } = window.__atlas;
      return { releaseId, view, viewport, labels: visiblePlaceTargets };
    });
    await page
      .locator('.map-canvas canvas')
      .screenshot({ path: `${evidence}/terrain-${language}.png` });
    await writeFile(`${evidence}/terrain-${language}.json`, JSON.stringify(state, null, 2));
    console.log(`${language}: ${state.labels.map(({ name }) => name).join(', ')}`);
    await page.close();
  }
} finally {
  await browser?.close();
  server.kill();
  await stopped;
}
