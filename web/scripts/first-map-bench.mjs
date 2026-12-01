import { createHash } from 'node:crypto';
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadavg } from 'node:os';
import { parseArgs } from 'node:util';
import { firstMapServer } from './first-map-server.mjs';
import { observeMapPixels } from './first-map-pixels.mjs';

const { values } = parseArgs({
  options: {
    site: { type: 'string' },
    stats: { type: 'string' },
    out: { type: 'string' },
    runs: { type: 'string', default: '9' },
    screens: { type: 'boolean' },
  },
});
const site = resolve(values.site ?? 'data/bytes/site');
const out = resolve(values.out ?? 'data/bytes/measurement');
const repeats = Number(values.runs);
if (!Number.isInteger(repeats) || repeats < 1) throw new Error('Expected a positive run count');
mkdirSync(out, { recursive: true });
const { server, sizes, spki, beginTrace } = firstMapServer(site);
const edition = JSON.parse(readFileSync(join(site, 'releases/aliases.json')))['at-public'];
const manifest = JSON.parse(readFileSync(join(site, 'releases', edition, 'manifest.json')));
if (manifest.audience !== 'public' || manifest.world !== 'at')
  throw new Error('Expected public Austria');
if (!existsSync(join(site, 's/index.json')))
  throw new Error('Assemble the public share previews before benchmarking');
const devices = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
const sum = (rows) =>
  Object.fromEntries(
    ['raw', 'gzip', 'br'].map((key) => [key, rows.reduce((n, r) => n + r[key], 0)]),
  );
const pathname = (url) => decodeURIComponent(new URL(url).pathname);
// The renderer entry is identified by the Angular build metadata. Check it against the
// assembled files so a stale stats file cannot silently classify a different build.
const stats = JSON.parse(
  readFileSync(
    values.stats ??
      (existsSync(site + '.stats.json')
        ? site + '.stats.json'
        : 'web/dist/atlas4x/browser-stats.json'),
  ),
);
const renderer = Object.entries(stats.outputs).find(([, v]) =>
  v.entryPoint?.endsWith('/pixi-map-renderer.ts'),
)?.[0];
const main = Object.entries(stats.outputs).find(([, v]) => v.entryPoint === 'src/main.ts')?.[0];
if (!main || !existsSync(join(site, main)) || (renderer && !existsSync(join(site, renderer))))
  throw new Error('Pass --stats from the production build that produced --site');
function staticDependencies(paths) {
  const files = new Set(paths);
  for (const path of files) {
    for (const dep of stats.outputs[path.slice(1)]?.imports ?? []) {
      if (dep.kind === 'import-statement') files.add('/' + dep.path);
    }
  }
  return files;
}
const entries = readdirSync(site)
  .filter((name) => /^(main-|styles-|polyfills-).+\.(?:js|css)$/.test(name))
  .map((name) => '/' + name);
const initial = Array.from(staticDependencies(entries), (path) => ({ path, ...sizes(path) }));
const shell = Object.entries(stats.outputs).find(
  ([, v]) => v.entryPoint === 'src/bootstrap.ts',
)?.[0];
const blocking = staticDependencies([
  '/',
  '/releases/aliases.json',
  ...entries,
  ...(renderer ? ['/' + renderer] : []),
  ...Object.entries(stats.outputs)
    .filter(([, v]) => v.entryPoint === 'src/assets/i18n/en.json')
    .map(([file]) => '/' + file),
  ...(shell ? ['/' + shell] : []),
]);
const results = {
  commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  edition,
  sha256: Object.fromEntries(
    ['index.html', '_headers', 'releases/' + edition + '/manifest.json'].map((path) => [
      path,
      createHash('sha256')
        .update(readFileSync(join(site, path)))
        .digest('hex'),
    ]),
  ),
  settings: {
    devices,
    dpr: 1,
    renderer: 'SwiftShader',
    protocol: 'HTTP/2',
    gzipLevel: 6,
    brotliQuality: 6,
    latencyMs4G: 150,
    bytesPerSecond4G: 1125000,
  },
  initial,
  initialTotal: sum(initial),
  runs: [],
};

function observeNetwork(cdp, served) {
  const rows = new Map();
  let nav;
  cdp.on('Network.requestWillBeSent', (e) => {
    if (!e.request.url.startsWith('https:')) return;
    if (e.type === 'Document') nav = e;
    const parent =
      e.initiator.stack?.callFrames.find((f) => f.url.startsWith('https:'))?.url ?? e.initiator.url;
    rows.set(e.requestId, {
      path: pathname(e.request.url),
      start: e.timestamp,
      initiator: parent ? pathname(parent) : null,
      chunks: [],
      type: e.type,
    });
  });
  cdp.on('Network.responseReceived', (e) => {
    const r = rows.get(e.requestId);
    if (r)
      Object.assign(r, {
        status: e.response.status,
        diskCache: e.response.fromDiskCache,
        protocol: e.response.protocol,
        encoding:
          Object.entries(e.response.headers).find(
            ([k]) => k.toLowerCase() === 'content-encoding',
          )?.[1] ?? 'identity',
      });
  });
  cdp.on('Network.responseReceivedExtraInfo', (e) => {
    const r = rows.get(e.requestId);
    if (r) r.networkStatus = e.statusCode;
  });
  cdp.on('Network.requestServedFromCache', (e) => {
    const r = rows.get(e.requestId);
    if (r) r.cache = true;
  });
  cdp.on('Network.dataReceived', (e) =>
    rows.get(e.requestId)?.chunks.push({ at: e.timestamp, bytes: e.encodedDataLength }),
  );
  cdp.on('Network.loadingFinished', (e) => {
    const r = rows.get(e.requestId);
    if (r) Object.assign(r, { end: e.timestamp, wire: e.encodedDataLength });
  });
  return (paint, origin) => {
    const zero = nav.timestamp + (origin / 1000 - nav.wallTime);
    const cutoff = zero + paint.ms / 1000;
    const requests = [];
    for (const r of rows.values()) {
      if (r.start > cutoff) continue;
      const complete = r.end <= cutoff;
      const sourceIndex =
        (r.cache || r.diskCache) && r.wire === 0
          ? -1
          : served.findIndex((hit) => hit.path === r.path);
      const source = sourceIndex < 0 ? undefined : served.splice(sourceIndex, 1)[0];
      const cached = !source || source.status === 304;
      const encoding = source?.encoding ?? r.encoding;
      const size = sizes(r.path);
      const bytes = cached
        ? 0
        : complete
          ? size[encoding === 'br' ? 'br' : encoding === 'gzip' ? 'gzip' : 'raw']
          : r.chunks.filter((c) => c.at <= cutoff).reduce((n, c) => n + c.bytes, 0);
      const startMs = Math.max(0, (r.start - zero) * 1000);
      const endMs = complete ? (r.end - zero) * 1000 : null;
      if (source && source.status >= 400)
        throw new Error('Unexpected HTTP ' + source.status + ' for ' + r.path);
      requests.push({
        path: r.path,
        type: r.type,
        initiator: r.initiator,
        startMs,
        endMs,
        protocol: r.protocol,
        status: source?.status ?? r.networkStatus ?? r.status ?? null,
        complete,
        cached,
        encoding: encoding ?? null,
        serverHit: !!source,
        bodyBytes: bytes,
        wireBytes: complete ? r.wire : null,
        ...size,
      });
    }
    // Runtime initiator alone points back to the loader for every fetch. Include the
    // loader's explicit alias -> manifest -> inventoried-file dependencies.
    const byPath = new Map();
    for (const r of requests) {
      const parent =
        r.initiator === '/'
          ? '/'
          : r.path.endsWith('/manifest.json') && r.path.startsWith('/releases/')
            ? '/releases/aliases.json'
            : r.path.startsWith('/releases/' + edition + '/')
              ? '/releases/' + edition + '/manifest.json'
              : r.initiator;
      const p = byPath.get(parent) ?? byPath.get('/');
      r.parent = p?.path ?? null;
      r.depth = (p?.depth ?? 0) + 1;
      byPath.set(r.path, r);
    }
    const finished = requests.filter((r) => r.complete);
    // ReleaseLoader has a single join before publishing. On the default URL, every
    // inventoried read before that join is required by it (post-publish reads are not).
    for (const r of requests)
      r.blocking =
        blocking.has(r.path) ||
        (r.path.startsWith('/releases/' + edition + '/') && r.startMs < paint.published);
    const critical = finished.filter((r) => r.blocking);
    const criticalDepth = Math.max(...critical.map((r) => r.depth));

    return {
      requests,
      criticalCount: critical.length,
      criticalDepth,
      criticalFootprint: sum(critical),
      requestedFootprint: sum(requests),
      completedFootprint: sum(finished),
      releaseFootprint: sum(requests.filter((r) => r.path.startsWith('/releases/'))),
      bodyBytes: requests.reduce((n, r) => n + r.bodyBytes, 0),
      requestCount: requests.length,
      httpRequests: requests.filter((r) => r.serverHit).length,
      completedCount: finished.length,
      depth: Math.max(...finished.map((r) => r.depth)),
    };
  };
}
const port = Number(
  execFileSync('scripts/worktree-env.sh', ['--web-port'], { encoding: 'utf8' }).trim(),
);
await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok));
const url = 'https://127.0.0.1:' + port + '/';
let browser;
async function visit(context, profile, device, cache, i) {
  const page = await context.newPage();
  try {
    await page.addInitScript(observeMapPixels);
    const cdp = await context.newCDPSession(page);
    const finish = observeNetwork(cdp, beginTrace());
    await cdp.send('Network.enable');
    if (profile === '4G')
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 150,
        downloadThroughput: 1125000,
        uploadThroughput: 1125000,
        connectionType: 'cellular4g',
      });
    await page.goto(url, { waitUntil: 'commit' });
    await page
      .waitForFunction(() => window.firstMapPixels, null, { timeout: 45000 })
      .catch(async (e) => {
        throw new Error(
          JSON.stringify(
            await page.evaluate(() => ({
              probe: window.lastMapProbe,
              text: document.body.innerText.slice(0, 500),
            })),
          ),
          { cause: e },
        );
      });
    const { paint, origin } = await page.evaluate(() => ({
      paint: window.firstMapPixels,
      origin: performance.timeOrigin,
    }));
    // Allow CDP's network events for the observed frame to reach the observer.
    // Production mounts the arrival guide exclusively when AtlasStartup.firstFrame is true.
    // Confirm that flag without moving the pixel timestamp to the guide's later lazy import.
    await page.locator('app-tour-guide .note').waitFor();
    await page.waitForLoadState('networkidle');
    return { profile, device, cache, i, paint, ...finish(paint, origin) };
  } finally {
    await page.close();
  }
}
function report() {
  const summaries = [];
  const breakdown = ['# Requests in each median-paint run', ''];
  const table = [
    '| View | Network | Cache | n | Paint p50/p90 ms | Body bytes p50/p90 | Requests p50/p90 | Depth p50/p90 | Blocking p50/p90 | Raw/gzip/br requested p50 | Raw/gzip/br release p50 |',
    '|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const device of Object.keys(devices))
    for (const profile of ['native', '4G'])
      for (const cache of ['cold', 'warm']) {
        const rows = results.runs.filter(
          (r) => r.device === device && r.profile === profile && r.cache === cache,
        );
        if (!rows.length) continue;
        const representative = rows.toSorted((a, b) => a.paint.ms - b.paint.ms)[
          Math.ceil(rows.length / 2) - 1
        ];
        breakdown.push(
          '## ' + [device, profile, cache].join(' · '),
          '',
          '| Path | Start ms | End ms | Parent | Depth | Blocking | Raw | Gzip | Brotli | Network body at paint |',
          '|---|---:|---:|---|---:|---|---:|---:|---:|---:|',
        );
        for (const r of representative.requests)
          breakdown.push(
            '| ' +
              [
                r.path,
                Math.round(r.startMs),
                r.endMs === null ? 'in flight' : Math.round(r.endMs),
                r.parent ?? '—',
                r.depth,
                r.blocking ? 'yes' : '',
                r.raw,
                r.gzip,
                r.br,
                r.bodyBytes,
              ].join(' | ') +
              ' |',
          );
        breakdown.push('');
        const quantiles = (fn) => {
          const v = rows.map(fn).sort((a, b) => a - b);
          return {
            median: v[Math.ceil(v.length * 0.5) - 1],
            p90: v[Math.ceil(v.length * 0.9) - 1],
          };
        };
        const range = (fn) => Object.values(quantiles(fn)).map(Math.round).join(' / ');
        summaries.push({
          device,
          profile,
          cache,
          n: rows.length,
          paintMs: quantiles((r) => r.paint.ms),
          bodyBytes: quantiles((r) => r.bodyBytes),
          requests: quantiles((r) => r.requestCount),
          httpRequests: quantiles((r) => r.httpRequests),
          blocking: quantiles((r) => r.criticalCount),
          depth: quantiles((r) => r.criticalDepth),
          ...Object.fromEntries(
            [
              'requestedFootprint',
              'completedFootprint',
              'releaseFootprint',
              'criticalFootprint',
            ].map((key) => [
              key,
              Object.fromEntries(
                ['raw', 'gzip', 'br'].map((codec) => [codec, quantiles((r) => r[key][codec])]),
              ),
            ]),
          ),
        });
        table.push(
          '| ' +
            [
              device,
              profile,
              cache,
              rows.length,
              range((r) => r.paint.ms),
              range((r) => r.bodyBytes),
              range((r) => r.requestCount),
              range((r) => r.criticalDepth),
              range((r) => r.criticalCount),
              ...['requestedFootprint', 'releaseFootprint'].map((k) =>
                ['raw', 'gzip', 'br'].map((f) => range((r) => r[k][f]).split(' / ')[0]).join(' / '),
              ),
            ].join(' | ') +
            ' |',
        );
      }
  writeFileSync(
    join(out, 'results.json'),
    JSON.stringify({ ...results, summaries }, null, 2) + '\n',
  );
  writeFileSync(join(out, 'requests.md'), breakdown.join('\n') + '\n');
  writeFileSync(join(out, 'summary.md'), table.join('\n') + '\n');
}
try {
  browser = await chromium.launch({
    args: [
      '--ignore-certificate-errors-spki-list=' + spki,
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
    ],
  });
  results.browser = browser.version();
  if (values.screens) {
    const { captureScreens } = await import('./first-map-screens.mjs');
    await captureScreens(browser, url, out, devices);
  } else {
    for (const [device, viewport] of Object.entries(devices)) {
      const options = {
        viewport,
        deviceScaleFactor: 1,
        isMobile: device === 'phone',
        hasTouch: device === 'phone',
        locale: 'en-GB',
      };
      // Prime server compression and browser process startup outside measured contexts.
      const primer = await browser.newContext(options);
      await visit(primer, 'native', device, 'primer', 0);
      await primer.close();
      for (let i = 1; i <= repeats; i++)
        for (const profile of i % 2 ? ['native', '4G'] : ['4G', 'native']) {
          const ctx = await browser.newContext(options);
          try {
            for (const cache of ['cold', 'warm']) {
              const load = loadavg();
              const row = await visit(ctx, profile, device, cache, i);
              results.runs.push({ ...row, load });
              console.log(device, profile, cache, i, Math.round(row.paint.ms), row.bodyBytes);
            }
            report();
          } finally {
            await ctx.close();
          }
        }
    }
  }
} finally {
  await browser?.close();
  await new Promise((ok) => server.close(ok));
}
