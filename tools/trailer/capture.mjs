// Capture the released site with one software-rendered Chromium page.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { mapClassBreaks, sequentialClass } from '../../web/src/app/map/palette.ts';

const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))(
  'playwright',
);
const [url, work] = process.argv.slice(2);
if (!url || !work) throw new Error('Usage: node tools/trailer/capture.mjs SITE_URL WORK_DIR');
const edition = 'at-2026.16+rules-0.4.1.r3-public';
const release = path.join('data/releases', edition);
const manifest = await readFile(path.join(release, 'manifest.json'));
const digest = createHash('sha256').update(manifest).digest('hex');
const grid = JSON.parse(await readFile(path.join(release, 'tiles/index.json')));
const population = JSON.parse(await readFile(path.join(release, 'tiles/pop.total.json')));
const tile = grid.q.findIndex((q, i) => q === 634 && grid.r[i] === 649);
const width = JSON.parse(manifest).grid.widthMeters;
const zoom = 86;
const x = width * (634 + 649 / 2);
const y = ((1.5 * width) / Math.sqrt(3)) * 649;
await mkdir(work, { recursive: true });
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    locale: 'en',
  });
  await page.addInitScript(() => {
    localStorage.setItem('atlas4x.firstTour.v1', 'dismissed');
    localStorage.setItem('atlas4x.theme', 'dark');
  });
  const query = new URLSearchParams({
    release: edition,
    lang: 'en',
    lens: 'population',
    view: [x, y, zoom].join(','),
  });
  await page.goto(url + '/?' + query);
  const marker = await page.locator('[data-digest]').first().getAttribute('data-digest');
  if (marker !== digest) throw new Error('Site / release digest mismatch');
  const canvas = page.locator('.map-canvas canvas');
  await canvas.waitFor();
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  // Wait for equal consecutive canvas samples; production has no debug hook.
  async function settle() {
    let last;
    let stable = 0;
    for (let i = 0; i < 50; i++) {
      await page.waitForTimeout(200);
      const png = await canvas.screenshot();
      stable = last?.equals(png) ? stable + 1 : 0;
      if (stable >= 2) return;
      last = png;
    }
    throw new Error('Canvas did not settle');
  }
  async function shot(name) {
    await page.screenshot({ path: path.join(work, name + '.png') });
  }
  await settle();
  const box = await canvas.boundingBox();
  console.log('Canvas', box, page.url());
  await shot('interface');
  const style = await page.addStyleTag({
    content:
      'body * {visibility:hidden!important} .map-canvas canvas {visibility:visible!important}',
  });
  await shot('canvas');
  await style.evaluate((e) => e.remove());
  await page.mouse.move(700, 680);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(700 + i * 3, 680 + i);
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await shot('drag-' + String(i).padStart(2, '0'));
  }
  await page.waitForTimeout(300);
  await page.mouse.up();
  await settle();
  await shot('drag-end');
  const moved = new URL(page.url()).searchParams.get('view').split(',').map(Number);
  // Avoid the city banner and landmark hit targets near the centre of the hex.
  const cx = box.x + box.width / 2 + ((x - moved[0]) * zoom) / width,
    cy = box.y + box.height / 2 - ((y - moved[1]) * zoom) / width;
  let click;
  for (const [dx, dy] of [
    [-21, 19],
    [0, 28],
    [-24, -12],
  ]) {
    click = [cx + dx, cy + dy];
    await page.mouse.click(...click);
    await page.mouse.move(2, 2);
    await page.waitForTimeout(350);
    if (new URL(page.url()).searchParams.get('tile') === '634_649') break;
  }
  const exact = Math.round(population.values[tile]).toLocaleString('en-US');
  await page.getByText(new RegExp(exact)).first().waitFor({ timeout: 10000 });
  if (new URL(page.url()).searchParams.get('tile') !== '634_649')
    throw new Error('Unexpected selection ' + page.url());
  await settle();
  await shot('inspector');
  const source = page
    .getByRole('button', { name: 'Method & sources: Population', exact: true })
    .first();
  const sourceBox = await source.boundingBox();
  await source.click();
  await page.mouse.move(2, 2);
  await settle();
  await shot('source');
  await source.click();
  const selected = page.url();
  // Same released renderer, with relief and optional overlays disabled for flat-patch checks.
  for (const layer of ['relief', 'wonders', 'transport', 'borders', 'lakes', 'corridors'])
    query.set(layer, '0');
  await page.goto(url + '/?' + query);
  await canvas.waitFor();
  await page.waitForLoadState('networkidle');
  await page.addStyleTag({
    content:
      'body * {visibility:hidden!important} .map-canvas canvas {visibility:visible!important}',
  });
  await settle();
  await shot('flat-app');
  const metrics = JSON.parse(await readFile(path.join(release, 'metrics.json')));
  const breaks = mapClassBreaks(
    'pop.total',
    metrics.find((m) => m.id === 'pop.total').scale.breaks,
  );
  const palette = breaks.map((_, i) => sequentialClass(i, breaks.length, 'pop.total'));
  await writeFile(
    path.join(work, 'capture.json'),
    JSON.stringify(
      {
        edition,
        digest,
        box,
        x,
        y,
        zoom,
        selected,
        moved,
        click,
        sourceClick: [sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2],
        width,
        breaks,
        palette,
        population: population.values[tile],
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
