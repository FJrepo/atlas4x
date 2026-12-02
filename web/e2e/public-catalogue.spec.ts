import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type {} from '../src/app/app';
import type { Manifest } from '../src/app/core/release/release';
import { chooseLens } from './legend';

const en: typeof import('../src/assets/i18n/en.json') = JSON.parse(
  readFileSync(new URL('../src/assets/i18n/en.json', import.meta.url), 'utf8'),
);
const site = new URL('../../data/site/', import.meta.url);
const aliases = new URL('releases/aliases.json', site);
const releaseId: string = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8'))['at-public']
  : '';
const base = `/releases/${encodeURIComponent(releaseId)}/`;
const voiceBase = `/voice-packs/${encodeURIComponent(releaseId)}/`;
const catalogueFile = new URL('releases/index.json', site);
const catalogue: { id: string; title: { en: string; de: string } }[] = existsSync(catalogueFile)
  ? JSON.parse(readFileSync(catalogueFile, 'utf8'))
  : [];

const mapCanvas = (page: Page) => page.locator('#atlas-map canvas');
const reachBands = (page: Page) => page.getByRole('list', { name: 'Reachable tiles by turn' });

test('a hand-typed plus opens and preloads the pinned public edition', async ({ page }) => {
  await page.goto(`/?release=${releaseId}&lang=en`);
  await expect(mapCanvas(page)).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, 'atlasEditionRequests')?.url)).toBe(
    base + 'manifest.json',
  );
  await expect.poll(() => new URL(page.url()).searchParams.get('release')).toBe(releaseId);
});

test('open Wonders and Sources recover from interrupted post-paint reads', async ({ page }) => {
  let interruptCredits!: () => void;
  let interruptWonders!: () => void;
  const creditsGate = new Promise<void>((resolve) => (interruptCredits = resolve));
  const wondersGate = new Promise<void>((resolve) => (interruptWonders = resolve));
  let credits = 0;
  let wonders = 0;
  await page.route('**/credits.json', async (route) => {
    if (++credits > 2) await route.continue();
    else {
      await creditsGate;
      await route.abort();
    }
  });
  await page.route('**/tiles/wonder-features.json', async (route) => {
    if (++wonders > 2) await route.continue();
    else {
      await wondersGate;
      await route.abort();
    }
  });
  await page.addInitScript(() => localStorage.setItem('atlas4x.firstTour.v1', 'dismissed'));
  try {
    await page.goto('/?lang=en');
    const wondersButton = page.getByRole('button', { name: en.wonders, exact: true });
    const wondersDialog = page.getByRole('dialog', { name: en.wonders });
    const sourcesLink = page.getByRole('link', { name: en.about });
    const sourcesDialog = page.getByRole('dialog', { name: en.about });
    await wondersButton.click();
    await expect(wondersDialog.getByRole('status')).toHaveText(en.sourceLoading);
    await wondersDialog.getByRole('button', { name: en.close }).click();

    await sourcesLink.click();
    await expect(sourcesDialog.getByRole('status')).toHaveText(en.sourceLoading);
    await expect(sourcesDialog.locator('.credit-list li')).toHaveCount(0);
    interruptCredits();
    await expect(sourcesDialog.getByRole('alert')).toHaveText(en.sourceLoadFailed);
    await expect(sourcesDialog.getByRole('button', { name: en.retry })).toBeVisible();
    await sourcesDialog.getByRole('button', { name: en.close }).click();

    await sourcesLink.click();
    await expect(sourcesDialog.locator('#source-ghsl')).toBeVisible();
    expect(credits).toBe(3);
    await sourcesDialog.getByRole('button', { name: en.close }).click();
    await expect(wondersDialog).toBeHidden();

    await wondersButton.click();
    await expect(wondersDialog.getByRole('status')).toHaveText(en.sourceLoading);
    interruptWonders();
    await expect(wondersDialog.getByRole('alert')).toHaveText(en.sourceLoadFailed);
    await wondersDialog.getByRole('button', { name: en.retry }).click();
    await expect(wondersDialog.locator('.totals')).toBeVisible();
    expect(wonders).toBe(3);
  } finally {
    interruptCredits();
    interruptWonders();
  }
});

test('public Austria works with enforced CSP and without diagnostics or off-origin requests', async ({
  page,
  context,
  baseURL,
}, testInfo) => {
  test.setTimeout(75_000);
  const offOrigin: string[] = [];
  const violations: string[] = [];
  const errors: string[] = [];
  const workers: string[] = [];
  const requests = new Set<string>();
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin !== baseURL) offOrigin.push(request.url());
    requests.add(url.pathname);
  });
  page.on('worker', (worker) => workers.push(new URL(worker.url()).pathname));
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (/content security policy/i.test(message.text())) violations.push(message.text());
  });
  await page.exposeFunction('recordCspViolation', (directive: string, uri: string) => {
    violations.push(`${directive}: ${uri}`);
  });
  await page.addInitScript(() =>
    document.addEventListener('securitypolicyviolation', (event) => {
      void (
        window as unknown as {
          recordCspViolation: (directive: string, uri: string) => Promise<void>;
        }
      ).recordCspViolation(event.effectiveDirective, event.blockedURI);
    }),
  );
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.emulateMedia({ reducedMotion: 'reduce' });

  try {
    const home = await page.goto('/?dev=1&benchmark&tracking=test#private-fragment');
    expect(home?.headers()['content-security-policy']).toContain("script-src-attr 'none'");
    await expect(mapCanvas(page)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Austria', exact: true })).toBeVisible();
    expect(await page.evaluate(() => '__atlas' in window)).toBe(false);
    await page.getByRole('button', { name: en.releaseDetails }).click();
    const details = page.locator('#vintage-details:popover-open');
    await expect(details.locator('.current-edition dd')).toBeHidden();
    await details.getByText('Details', { exact: true }).click();
    await expect(details.locator('.current-edition dd')).toHaveText(releaseId);
    await expect(page.getByRole('combobox', { name: en.changeEdition })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await chooseLens(page, 'Population');
    await expect.poll(() => new URL(page.url()).searchParams.get('lens')).toBe('population');
    await page.getByRole('button', { name: en.share, exact: true }).click();
    await expect(page.locator('.share-toast')).toHaveText(/copied/i);
    const shared = await page.evaluate(() => navigator.clipboard.readText());
    const sharedParams = new URL(shared).searchParams;
    expect(sharedParams.has('tracking')).toBe(false);
    expect(sharedParams.has('benchmark')).toBe(false);
    expect(sharedParams.has('dev')).toBe(false);
    expect(sharedParams.get('lang')).toBe('en');
    expect(new URL(shared).hash).toBe('');
    expect(sharedParams.get('release')).toBe(releaseId);
    expect(sharedParams.get('lens')).toBe('population');
    await page.goto(shared);
    await expect(mapCanvas(page)).toBeVisible();
    await expect(page.locator('.edition-notice')).toHaveCount(0);

    await page.getByRole('button', { name: 'Explorer', exact: true }).click();
    const explorer = page.getByRole('region', { name: 'Explorer', exact: true });
    await explorer.getByRole('button', { name: 'Scatter plot', exact: true }).click();
    await expect(explorer.locator('.chart canvas').first()).toBeVisible();
    await expect(explorer.locator('#scatter-note')).toContainText('plotted');

    await page.goto('/?tile=575_620&view=4426257,2685033,48');
    await expect(mapCanvas(page)).toBeVisible();
    await expect
      .poll(() => [...requests].some((path) => path.startsWith(`${base}relief/normal/1/`)))
      .toBe(true);
    await expect
      .poll(() => [...requests].some((path) => path.startsWith(`${base}relief/ao/1/`)))
      .toBe(true);
    await page.getByRole('button', { name: 'Show reachability', exact: true }).click();
    await expect(reachBands(page).getByRole('listitem')).toHaveCount(10);
    await expect(page.getByRole('region', { name: 'Reachability', exact: true })).toContainText(
      'Innsbruck',
    );
    expect(new Set(workers).size).toBeGreaterThanOrEqual(3);

    await page.getByRole('button', { name: 'Advisors', exact: true }).click();
    const advisors = page.getByRole('dialog', { name: 'Advisors', exact: true });
    await expect(advisors.getByText(en.advisorFiction, { exact: false })).toBeVisible();
    const avatar = advisors.locator('.topic > summary .portrait img').first();
    await expect(avatar).toBeVisible();
    await expect
      .poll(() => avatar.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
    await expect
      .poll(() => avatar.evaluate((img) => new DOMMatrix(getComputedStyle(img).transform).a))
      .toBeGreaterThan(1.5);

    const voices = existsSync(new URL(`voice-packs/${releaseId}/index.json`, site));
    if (voices) {
      const clipResponse = page.waitForResponse((response) =>
        new URL(response.url()).pathname.startsWith(`${voiceBase}clips/`),
      );
      const voicedTopic = advisors
        .locator('.topic')
        .filter({ has: page.locator('button.voice') })
        .first();
      await voicedTopic.locator('> summary').click();
      const play = voicedTopic.locator('button.voice').first();
      await expect(play).toHaveAccessibleName(/^Read aloud \(/);
      await play.click();
      const clip = await clipResponse;
      expect(clip.ok()).toBe(true);
      expect(clip.headers()['content-type']).toBe('audio/ogg');
      await expect(play).toHaveAttribute('aria-pressed', 'true');
      await expect(play).toHaveAccessibleName('Stop');
    }
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: en.about, exact: true }).click();
    const about = page.getByRole('dialog', { name: en.about, exact: true });
    const edition = about.getByRole('region', { name: en.edition, exact: true });
    for (const file of [
      'LICENSE',
      'LICENSE-ASSETS',
      'LICENSES/CC-BY-4.0.txt',
      'LICENSES/CC0-1.0.txt',
      'THIRD-PARTY-NOTICES.md',
    ]) {
      await expect(about.locator(`a[href="/${file}"]`)).toBeVisible();
      const response = await page.request.get('/' + file);
      expect(await response.body()).toEqual(
        readFileSync(new URL('../../' + file, import.meta.url)),
      );
    }
    await expect(edition).toContainText(releaseId);
    await expect(edition.getByRole('link', { name: 'ODbL-1.0' })).toHaveAttribute(
      'href',
      'https://opendatacommons.org/licenses/odbl/1-0/',
    );
    await expect(edition.getByRole('link', { name: en.databaseDownload })).toHaveAttribute(
      'href',
      `/releases/${encodeURIComponent(releaseId).replaceAll('%2B', '+')}.zip`,
    );
    await expect(edition).toContainText(en.databaseThirdPartyTerms);
    await expect(edition.getByText(en.earlierEditions, { exact: true })).toHaveCount(
      catalogue.length > 1 ? 1 : 0,
    );
    await expect(about.getByRole('link', { name: /OpenStreetMap/ }).first()).toBeVisible();
    expect([...requests].filter((path) => path.endsWith('/manifest.json'))).toEqual([
      `${base}manifest.json`,
    ]);
  } finally {
    await testInfo.attach('public-browser-evidence', {
      body: JSON.stringify(
        { requests: requests.size, workers: [...new Set(workers)], violations, offOrigin, errors },
        null,
        2,
      ),
      contentType: 'application/json',
    });
    expect(violations, 'CSP violations').toEqual([]);
    expect(offOrigin, 'off-origin requests').toEqual([]);
    expect(errors, 'page errors').toEqual([]);
  }
});

test('the assembled catalogue, asset MIME types and missing-file responses', async ({
  request,
}) => {
  expect(releaseId).toMatch(/^at-.*-public$/);
  const manifestPath = `${base}manifest.json`;
  const manifest = await (await request.get(manifestPath)).json();
  expect(manifest).toMatchObject({ releaseId, world: 'at', audience: 'public' });
  expect(await (await request.get('/releases/aliases.json')).json()).toEqual({
    'at-public': releaseId,
  });
  expect(catalogue[0]).toMatchObject({ id: releaseId, title: { en: expect.any(String) } });
  expect(await (await request.get('/releases/index.json')).json()).toEqual(catalogue);
  expect(new Set(catalogue.map(({ id }) => id)).size).toBe(catalogue.length);
  for (const { id } of catalogue) {
    const encoded = encodeURIComponent(id);
    const { releaseId: manifestId, audience } = await (
      await request.get(`/releases/${encoded}/manifest.json`)
    ).json();
    expect([manifestId, audience]).toEqual([id, 'public']);
    // The app links the literal '+' form; Cloudflare Pages matches _redirects against the literal path.
    const url = `/releases/${encoded.replaceAll('%2B', '+')}.zip`;
    expect(existsSync(new URL(`releases/${id}.zip`, site))).toBe(false);
    const redirect = await request.head(url, { maxRedirects: 0 });
    expect(redirect.status()).toBe(302);
    expect(redirect.headers()['location']).toMatch(
      /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\//,
    );
    expect(redirect.headers()['location']).toContain(`/${encoded}/atlas4x-odbl.zip`);
    const checksum = await request.get(`${url}.sha256`);
    expect(checksum.ok()).toBe(true);
    expect((await checksum.text()).trim().split('  ')).toEqual([
      expect.stringMatching(/^[a-f0-9]{64}$/),
      'atlas4x-odbl.zip',
    ]);
  }
  const record = JSON.parse(
    readFileSync(new URL('../../data/site-artifacts/build.json', import.meta.url), 'utf8'),
  );
  expect(record.verifierJarSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(record.verifierRuntimeSha256).toMatch(/^[a-f0-9]{64}$/);
  const home = await (await request.get('/')).text();
  for (const [attribute, name, suffix] of [
    ['property', 'og:url', '/'],
    ['property', 'og:image', '/og-image.png'],
    ['name', 'twitter:image', '/og-image.png'],
  ]) {
    expect(home).toContain(`${attribute}="${name}" content="${record.publicOrigin}${suffix}"`);
  }
  if (existsSync(new URL('voice-packs/' + releaseId + '/index.json', site))) {
    for (const file of ['LICENSE-ASSETS', 'LICENSES/CC-BY-4.0.txt', 'LICENSES/CC0-1.0.txt']) {
      expect(await (await request.get(voiceBase + file)).body()).toEqual(
        readFileSync(new URL('../../' + file, import.meta.url)),
      );
    }
  }
  const portraits = await (await request.get('/assets/advisors/advisors.json')).json();
  expect(portraits).toMatchObject({ licence: 'CC0-1.0', note: /Fictional.*AI-generated/ });
  expect(portraits.advisors).toHaveLength(9);
  for (const portrait of portraits.advisors) {
    expect(Object.keys(portrait.image)).toEqual(['files', 'focalPoint', 'alt']);
    expect(portrait.image.focalPoint.zoom).toBeGreaterThan(1);
    expect(portrait.image.alt).toEqual({ de: expect.any(String), en: expect.any(String) });
  }
  const relief = await (await request.get(`${base}${manifest.extensions.relief.index}`)).json();
  expect(relief.generator).toMatchObject({
    blender: expect.any(String),
    parameters: expect.any(Object),
  });
  expect(relief.generator).not.toHaveProperty('device');
  const html = await (await request.get('/')).text();
  const script = html.match(/src="([^"]+\.js)"/)![1];
  const css = html.match(/href="([^"]+\.css)"/)![1];
  const workers = readdirSync(site).filter((path) => /^worker-.*\.js$/.test(path));
  expect(workers.length).toBeGreaterThanOrEqual(3);
  let tileHashes = manifest.files;
  if (Object.hasOwn(manifest.files, 'relief-tiles.json')) {
    const response = await request.get(base + 'relief-tiles.json');
    expect(response.ok()).toBe(true);
    const bytes = await response.body();
    expect(bytes.byteLength).toBe(manifest.sizes['relief-tiles.json']);
    expect('sha256:' + createHash('sha256').update(bytes).digest('hex')).toBe(
      manifest.files['relief-tiles.json'],
    );
    tileHashes = (await response.json()).files;
  }
  const webp = Object.keys(tileHashes).find((path) => path.endsWith('.webp'))!;
  for (const [path, mime] of [
    ['/', 'text/html'],
    ['/_headers', 'text/html'],
    [`/${script}`, 'text/javascript'],
    ...workers.map((path) => [`/${path}`, 'text/javascript']),
    [`/${css}`, 'text/css'],
    [manifestPath, 'application/json'],
    [`${base}${webp}`, 'image/webp'],
    ['/3rdpartylicenses.txt', 'text/plain'],
    [`/releases/${encodeURIComponent(releaseId)}.zip.sha256`, 'text/plain'],
  ]) {
    const response = await request.head(path);
    expect(response.status(), path).toBe(path === '/_headers' ? 404 : 200);
    expect(response.headers()['content-type']).toContain(mime);
    expect(response.headers()['x-content-type-options']).toBe('nosniff');
    expect(response.headers()['content-security-policy']).toBeTruthy();
  }
  for (const path of [
    manifestPath,
    `${base}tiles/index.json`,
    `/${script}`,
    `/${css}`,
    ...workers.map((path) => '/' + path),
  ]) {
    expect((await request.head(path)).headers()['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    );
  }
  for (const path of [
    '/',
    '/index.html',
    '/releases/index.json',
    '/releases/aliases.json',
    '/s/index.json',
  ]) {
    expect((await request.head(path)).headers()['cache-control']).toBe('no-cache');
  }
  for (const path of [
    `${base}missing.json`,
    '/worker-missing.js',
    '/main.js.map',
    '/releases/mock-0.1/manifest.json',
  ]) {
    const response = await request.get(path);
    expect(response.status()).toBe(404);
    expect(await response.text()).toContain('Page not found');
  }
});

test('the extracted ZIP preserves the published manifest and every relief file', () => {
  const toolsDir = mkdtempSync(join(tmpdir(), 'atlas-zip-test-'));
  try {
    const archive = new URL(`../../data/site-artifacts/${releaseId}.zip`, import.meta.url);
    const checksum = readFileSync(new URL(`releases/${releaseId}.zip.sha256`, site), 'utf8');
    expect(createHash('sha256').update(readFileSync(archive)).digest('hex')).toBe(
      checksum.split(' ')[0],
    );
    execFileSync('unzip', ['-q', fileURLToPath(archive), '-d', toolsDir]);
    expect(readdirSync(toolsDir)).toEqual([releaseId]);
    expect(existsSync(join(toolsDir, releaseId, 'legal/index.html'))).toBe(false);
    const source = new URL(`../../data/releases/${releaseId}/`, import.meta.url);
    const manifest = readFileSync(new URL('manifest.json', source));
    const relief = Object.keys(JSON.parse(manifest.toString()).files).filter((path) =>
      path.startsWith('relief/'),
    );
    expect(relief).toContain('relief/index.json');
    if (JSON.parse(manifest.toString()).files['relief-tiles.json']) {
      relief.push(
        'relief-tiles.json',
        ...Object.keys(
          JSON.parse(readFileSync(new URL('relief-tiles.json', source), 'utf8')).files,
        ),
      );
    }
    for (const path of ['manifest.json', ...relief]) {
      const expected = readFileSync(new URL(path, source));
      expect(
        readFileSync(new URL(`releases/${releaseId}/${path}`, site)).equals(expected),
        path,
      ).toBe(true);
      expect(readFileSync(join(toolsDir, releaseId, path)).equals(expected), path).toBe(true);
    }
  } finally {
    rmSync(toolsDir, { recursive: true, force: true });
  }
});

test('a pinned municipality link opens a retained edition in the current client', async ({
  page,
}) => {
  const earlier = catalogue.find(({ id }) => id !== releaseId);
  test.skip(!earlier, 'Requires a retained public edition in the assembled catalogue');
  await page.goto('/');
  await expect(mapCanvas(page)).toBeVisible();
  await page.getByRole('button', { name: en.about, exact: true }).click();
  await page.getByText(en.earlierEditions, { exact: true }).click();
  await expect(page.locator(`a[title="${earlier!.id}"]`)).toBeVisible();
  const city = 'AT:gem:2026:60101';
  const old = `/releases/${encodeURIComponent(earlier!.id)}/`;
  const manifest = page.waitForResponse(
    (response) => new URL(response.url()).pathname === `${old}manifest.json`,
  );
  await page.goto(`/?release=${encodeURIComponent(earlier!.id)}&city=${encodeURIComponent(city)}`);
  expect((await manifest).ok()).toBe(true);
  await expect(page.getByRole('heading', { name: 'Graz', exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('release')).toBe(earlier!.id);
  expect(new URL(page.url()).searchParams.get('city')).toBe(city);
  await expect(page.locator('.edition-notice')).toBeVisible();
});

test('a default visit follows the live alias when the document hints a different edition', async ({
  page,
}) => {
  const alternate = catalogue.find(({ id }) => id !== releaseId);
  test.skip(!alternate, 'Requires two public editions');
  await page.route('**/aliases.json', (route) =>
    route.fulfill({ json: { 'at-public': alternate!.id } }),
  );
  await page.goto('/');
  await page.getByRole('button', { name: en.about, exact: true }).click();
  const edition = page
    .getByRole('dialog', { name: en.about })
    .getByRole('region', { name: en.edition, exact: true });
  await expect(edition.getByRole('link', { name: en.databaseDownload })).toHaveAttribute(
    'href',
    '/releases/' + encodeURIComponent(alternate!.id).replaceAll('%2B', '+') + '.zip',
  );
});

function trackEditionReads(page: Page): string[] {
  const reads: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/releases\/[^/]+\//.test(path)) reads.push(path);
  });
  return reads;
}

test('the public loader refuses a local manifest before fetching any edition payload', async ({
  page,
}) => {
  const reads = trackEditionReads(page);
  const localId = 'at-2000.1+rules-0.1.0';
  const manifestPath = `/releases/${encodeURIComponent(localId)}/manifest.json`;
  const manifest = await (await page.request.get(`${base}manifest.json`)).json();
  // The live alias has moved since the page pinned the digest for the published edition.
  await page.route('**/aliases.json', (route) => route.fulfill({ json: { 'at-public': localId } }));
  await page.route(
    (url) => url.pathname === manifestPath,
    (route) => route.fulfill({ json: { ...manifest, releaseId: localId, audience: 'local' } }),
  );
  await page.goto('/');
  await expect(page.getByRole('alert')).toHaveText(`${en.invalidError} · manifest.json (audience)`);
  await expect(mapCanvas(page)).toHaveCount(0);
  expect(reads).toEqual([manifestPath]);
});

test('the public loader rejects a same-ID manifest digest mismatch before fetching any payload', async ({
  page,
}) => {
  const reads = trackEditionReads(page);
  const manifestPath = `${base}manifest.json`;
  await page.route(
    (url) => url.pathname === manifestPath,
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()) + ' ' });
    },
  );
  await page.goto('/');
  await expect(page.getByRole('alert')).toHaveText(
    `${en.invalidError} · SHA-256 mismatch for release file manifest.json`,
  );
  await expect(mapCanvas(page)).toHaveCount(0);
  expect(reads).toEqual([manifestPath]);
});

test('the public client refuses changed bytes for a listed JSON file', async ({ page }) => {
  await page.route('**/credits.json', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()) + ' ' });
  });
  await page.goto('/');
  await expect(page.getByRole('alert')).toHaveText(
    `${en.invalidError} · SHA-256 mismatch for release file credits.json`,
  );
  await expect(mapCanvas(page)).toHaveCount(0);
});

test('the public strategy worker rejects a mismatched inventory hash', async ({ page }) => {
  const manifestPath = `${base}manifest.json`;
  const corridorPath = 'edges/corridors.json';
  const original = await (await page.request.get(manifestPath)).body();
  const manifest: Manifest = JSON.parse(original.toString());
  expect(manifest.files[corridorPath]).toMatch(/^sha256:[a-f0-9]{64}$/);
  manifest.files[corridorPath] = `sha256:${'0'.repeat(64)}`;
  const body = JSON.stringify(manifest);
  const originalDigest = createHash('sha256').update(original).digest('hex');
  const digest = createHash('sha256').update(body).digest('hex');

  // Pin the fixture manifest in both startup hints and serve the real corridor bytes.
  await page.route(
    (url) => url.pathname === '/',
    async (route) => {
      const response = await route.fetch();
      const html = await response.text();
      expect(html).toContain(`data-digest="${originalDigest}"`);
      expect(html).toContain(`"digest":"${originalDigest}"`);
      await route.fulfill({ response, body: html.replaceAll(originalDigest, digest) });
    },
  );
  await page.route(
    (url) => url.pathname === manifestPath,
    (route) => route.fulfill({ contentType: 'application/json', body }),
  );
  await page.goto('/?tile=575_620&view=4426257,2685033,48');
  await expect(mapCanvas(page)).toBeVisible();
  const [corridors] = await Promise.all([
    page.waitForResponse(
      (response) => new URL(response.url()).pathname === `${base}${corridorPath}`,
    ),
    page.getByRole('button', { name: 'Show reachability', exact: true }).click(),
  ]);
  expect(corridors.ok()).toBe(true);
  await expect(page.locator('.lens-feedback[role=alert]')).toHaveText(en.mapError);
  await expect(reachBands(page)).toHaveCount(0);
});

test('the public default requires at-public and never looks for a mock', async ({ page }) => {
  const manifests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/manifest.json')) manifests.push(path);
  });
  await page.route('**/aliases.json', (route) => route.fulfill({ json: { at: releaseId } }));
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText(en.releaseNotFound);
  expect(manifests).toEqual(['/releases/at-public/manifest.json']);
  await expect(mapCanvas(page)).toHaveCount(0);
});

const pilotTargets = {
  de: ['ort/wien-90001', 'ansicht/riesenrad', 'ansicht/bevoelkerung'],
  en: ['place/vienna-90001', 'view/riesenrad', 'view/population'],
};
const previewBase = `/s/${releaseId.replace('+', '-')}`;

test.describe('static share previews', () => {
  test.use({ javaScriptEnabled: false });

  test('serve all six pages with scraper-ready metadata and actual PNGs', async ({
    page,
    request,
  }) => {
    const indexResponse = await request.get('/s/index.json');
    expect(indexResponse.headers()['cache-control']).toBe('no-cache');
    const index = await indexResponse.json();
    expect(index.origin).toMatch(/^https:\/\/[^/]+$/);
    const key = previewBase.split('/').at(-1)!;
    expect(index.editions[key]).toBe(releaseId);
    const manifest = await (await request.get(base + 'manifest.json')).body();
    expect(index.manifestHashes[key]).toBe(createHash('sha256').update(manifest).digest('hex'));
    const cityUnits = await (await request.get(base + 'explorer/municipality/units.json')).json();
    const cityId = cityUnits.id.find((id: string) => /^AT:gem:\d{4}:90001$/.test(id));
    const cityPopulation = await (
      await request.get(base + 'explorer/municipality/pop.total.json')
    ).json();
    const residents: number = cityPopulation.values[cityUnits.id.indexOf(cityId)];
    expect(residents).toBeGreaterThan(0);
    const paths = Object.entries(pilotTargets).flatMap(([language, slugs]) =>
      slugs.map((slug) => `${previewBase}/${language}/${slug}/`),
    );
    expect(
      index.entries
        .filter((entry: { edition: string }) => entry.edition === key)
        .map((entry: { path: string }) => entry.path)
        .sort(),
    ).toEqual([...paths].sort());

    for (const path of paths) {
      const [, , , language, , slug] = path.split('/');
      const pageResponse = await page.goto(path);
      expect(pageResponse?.status()).toBe(200);
      expect(pageResponse?.headers()['content-type']).toBe('text/html; charset=utf-8');
      expect(pageResponse?.headers()['content-security-policy']).toContain(
        "script-src-attr 'none'",
      );
      await expect(
        page.getByRole('link', {
          name: language === 'de' ? 'Impressum & Datenschutz' : 'Imprint & privacy',
        }),
      ).toHaveAttribute('href', `/legal/#${language}`);
      const raw = await pageResponse!.text();
      const title = await page.title();
      const description = await page.locator('meta[name="description"]').getAttribute('content');
      const alt = await page.locator('main img').getAttribute('alt');
      expect(title).toMatch(/.+ · Atlas4X$/);
      expect(description).toBeTruthy();
      expect(alt).toBeTruthy();
      const canonical = index.origin + path;
      const image = canonical + 'card.png';
      const fields = {
        'og:type': 'website',
        'og:site_name': 'Atlas4X',
        'og:locale': language === 'de' ? 'de_AT' : 'en_GB',
        'og:url': canonical,
        'og:title': title,
        'og:description': description!,
        'og:image': image,
        'og:image:width': '1200',
        'og:image:height': '630',
        'og:image:type': 'image/png',
        'og:image:alt': alt!,
        'twitter:card': 'summary_large_image',
        'twitter:title': title,
        'twitter:description': description!,
        'twitter:image': image,
        'twitter:image:alt': alt!,
      };
      for (const [name, value] of Object.entries(fields)) {
        expect(raw).toContain(`"${name}"`);
        const attribute = name.startsWith('og:') ? 'property' : 'name';
        await expect(page.locator(`meta[${attribute}="${name}"]`)).toHaveAttribute(
          'content',
          value,
        );
      }
      await expect(page.locator('html')).toHaveAttribute('lang', language);
      await expect(page.locator('meta[charset]')).toHaveAttribute('charset', 'utf-8');
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', canonical);
      await expect(page.locator('script')).toHaveCount(0);
      await expect(page.getByRole('heading', { name: title })).toBeVisible();
      const link = await page
        .getByRole('link', { name: language === 'de' ? 'Karte öffnen' : 'Open map' })
        .getAttribute('href');
      expect(link).toContain('%2Brules-');
      const params = new URL(link!, index.origin).searchParams;
      expect(params.get('release')).toBe(releaseId);
      expect(params.get('lang')).toBe(language);
      if (slug.endsWith('-90001')) {
        expect(params.get('city')).toBe(cityId);
        expect(description).toContain(residents.toLocaleString(language));
        expect(alt).toContain(residents.toLocaleString(language));
      } else if (slug === 'riesenrad') {
        expect(params.get('place')).toBe('site:curated-wiener-riesenrad');
        expect(params.get('riesenrad')).toBe('1');
      } else {
        expect(params.get('lens')).toBe('population');
      }
      const png = await request.get(path + 'card.png');
      expect(png.ok()).toBe(true);
      expect(png.headers()['content-type']).toBe('image/png');
      const bytes = await png.body();
      expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1200, 630]);
      await expect
        .poll(() => page.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBe(1200);
    }
    expect((await request.get(previewBase + '/en/view/unknown/')).status()).toBe(404);
  });
});

test('copies only matching preview paths and opens the pinned destinations', async ({
  page,
  context,
  request,
}) => {
  test.setTimeout(75_000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { origin } = await (await request.get('/s/index.json')).json();
  const preview = page.getByRole('button', { name: en.sharePreview, exact: true });
  await page.goto('/?lang=en&lens=terrain');
  await expect(mapCanvas(page)).toBeVisible();
  await expect(preview).toHaveCount(0);
  for (const [slug, opened] of [
    [
      'view/population',
      () => expect.poll(() => new URL(page.url()).searchParams.get('lens')).toBe('population'),
    ],
    [
      'place/vienna-90001',
      () => expect(page.getByRole('heading', { name: /^(Vienna|Wien)$/ }).last()).toBeVisible(),
    ],
    [
      'view/riesenrad',
      () => expect(page.locator('#riesenrad-result-summary.distance')).toBeVisible(),
    ],
  ] as const) {
    const path = `${previewBase}/en/${slug}/`;
    await page.goto(path);
    await page.getByRole('link', { name: 'Open map' }).click();
    await expect(mapCanvas(page)).toBeVisible();
    await opened();
    await preview.click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(origin + path);
  }
  await page.getByRole('button', { name: 'DE · Deutsch' }).click();
  await page.getByRole('button', { name: 'Link für Vorschau kopieren' }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(origin + previewBase + '/de/ansicht/riesenrad/');
});

for (const path of [
  'credits.json',
  'tiles/unesco-features.json',
  'tiles/wonder-features.json',
  'tiles/country-shares.json',
]) {
  test('keeps the submitted map and retries pending ' + path, async ({ page }) => {
    let reads = 0;
    await page.route('**/' + path, (route) =>
      ++reads <= 2 ? route.abort('failed') : route.continue(),
    );
    await page.goto('/?lang=en');
    // On a first visit the tour note shows its own source status besides the map banner; use the banner.
    const banner = page.locator('.lens-feedback');
    await expect(banner.getByText(en.sourceLoadFailed)).toBeVisible();
    await expect(mapCanvas(page)).toBeVisible();
    const canvas = await mapCanvas(page).elementHandle();
    await banner.getByRole('button', { name: en.retry, exact: true }).click();
    await expect(page.getByText(en.sourceLoadFailed)).toHaveCount(0);
    await expect.poll(() => reads).toBe(3);
    await expect(page.locator('#about-sources #source-ghsl')).toHaveCount(1);
    expect(await canvas!.evaluate((node) => node.isConnected)).toBe(true);
  });
}

for (const [name, entry] of [
  ['dictionary', 'src/assets/i18n/en.json'],
  ['panel', 'src/app/advisors/advisors-panel.ts'],
]) {
  test('offers a bilingual reload after a failed ' + name + ' import', async ({ page }) => {
    const stats = JSON.parse(
      readFileSync(new URL('../../web/dist/atlas4x/browser-stats.json', import.meta.url), 'utf8'),
    );
    const chunk = Object.keys(stats.outputs).find((key) => stats.outputs[key].entryPoint === entry);
    expect(chunk).toBeTruthy();
    const pattern = '**/' + chunk;
    await page.route(pattern, (route) => route.abort('failed'));
    await page.goto('/?lang=en');
    if (name === 'panel') await page.getByRole('button', { name: 'Advisors', exact: true }).click();
    const reload = page.getByRole('button', { name: 'Neu laden / Reload' });
    await expect(reload).toBeVisible();
    await page.unroute(pattern);
    await reload.click();
    await expect(mapCanvas(page)).toBeVisible();
    await expect(reload).toHaveCount(0);
  });
}
