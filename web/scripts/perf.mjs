import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify, parseArgs } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { chromium } from '@playwright/test';
import { center, neighbour, ROW_SPACING, tileKey, WIDTH } from '../src/app/core/grid/grid.ts';
import { AUSTRIA_RELEASE, austriaRelease } from './austria-release.mjs';
import { STRESS_RELEASE, stressRelease } from './stress-release.mjs';

const browserDist = new URL('../dist/benchmark/browser/', import.meta.url);
const releases = new URL('../../data/releases/', import.meta.url);
const viewport = { width: 1280, height: 900 };
// The default look is the night atlas; `--theme light` measures the light map (first-visit preference).
let colorScheme = 'dark';
const gpuBufferCapBytes = 32 * 1024 * 1024;
// An earlier measurement found 24.96 MB at max zoom. 32 MiB leaves about a third of that measurement as headroom.
const typedArrayCapBytes = 32 * 1024 * 1024;
const softwareRenderer = /swiftshader|llvmpipe|lavapipe|softpipe|software|microsoft basic render/i;
const hardwareBackends = [
  { name: 'default', args: [] },
  { name: 'angle-gl', args: ['--use-angle=gl'] },
  { name: 'angle-vulkan', args: ['--use-angle=vulkan', '--enable-features=Vulkan'] },
];
const selectionKeys = [
  ['E', 'ArrowRight', 'ArrowLeft'],
  ['W', 'ArrowLeft', 'ArrowRight'],
  ['NE', 'e', 'z'],
  ['SW', 'z', 'e'],
  ['NW', 'q', 'c'],
  ['SE', 'c', 'q'],
];
const contentTypes = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
};
const compress = {
  br: (body) =>
    promisify(brotliCompress)(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } }),
  gzip: (body) => promisify(gzip)(body),
};
const safeChunkFile = /^-?\d+_-?\d+\.json$/;

function accepts(header, encoding) {
  const qualities = new Map(
    (header ?? '').split(',').map((entry) => {
      // Split on ';' without a backtracking regex (CodeQL js/polynomial-redos).
      const [name = '', ...params] = entry.split(';').map((part) => part.trim());
      const q = params.find((param) => param.toLowerCase().startsWith('q='));
      return [name.toLowerCase(), q === undefined ? 1 : Number(q.slice(2))];
    }),
  );
  return (qualities.get(encoding) ?? qualities.get('*') ?? 0) > 0;
}

async function startServer(port, releaseId, readRelease, preferred, build, preload) {
  await readFile(new URL('index.html', build));
  const releasePath = `/releases/${encodeURIComponent(releaseId)}/`;
  const cached = new Map();
  const encodeFile = (file, encoding, read) => {
    const key = `${file}:${encoding || 'identity'}`;
    if (!cached.has(key)) {
      const pending = read().then((body) => (encoding ? compress[encoding](body) : body));
      cached.set(key, pending);
      void pending.catch(() => cached.delete(key));
    }
    return cached.get(key);
  };
  if (preload) {
    for (const path of preload) {
      await encodeFile(`releases/${releaseId}/${path}`, preferred, () => readRelease(path));
    }
    for (const entry of await readdir(build, { withFileTypes: true })) {
      if (entry.isFile() && /\.(css|html|js|json)$/.test(entry.name)) {
        await encodeFile(entry.name, preferred, () => readFile(new URL(entry.name, build)));
      }
    }
  }
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://127.0.0.1').pathname;
      const isRelease = path.startsWith(releasePath);
      const file = path === '/' ? 'index.html' : decodeURIComponent(path.slice(1));
      const segments = file.split('/');
      if (
        !segments.every(
          (segment) => /^[a-zA-Z0-9][a-zA-Z0-9.+_-]*$/.test(segment) || safeChunkFile.test(segment),
        )
      ) {
        res.writeHead(404).end();
        return;
      }
      const extension = file.slice(file.lastIndexOf('.'));
      const encoding =
        contentTypes[extension] &&
        [preferred, preferred === 'br' ? 'gzip' : 'br'].find((format) =>
          accepts(req.headers['accept-encoding'], format),
        );
      const body = await encodeFile(file, encoding, () =>
        isRelease
          ? readRelease(decodeURIComponent(path.slice(releasePath.length)))
          : readFile(new URL(segments.map(encodeURIComponent).join('/'), build)),
      );
      res.writeHead(200, {
        'Cache-Control': isRelease
          ? 'public, max-age=31536000, immutable'
          : path === '/releases/index.json'
            ? 'no-cache'
            : 'no-store',
        'Content-Type': contentTypes[extension] ?? 'application/octet-stream',
        'Content-Length': Buffer.byteLength(body),
        Vary: 'Accept-Encoding',
        ...(encoding && { 'Content-Encoding': encoding }),
      });
      res.end(body);
    } catch (error) {
      res.writeHead(error.code === 'ENOENT' || error.code === 'EISDIR' ? 404 : 500).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return server;
}

function observePaint() {
  performance.setResourceTimingBufferSize(2000);
  const longTasks = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      longTasks.push({ start: entry.startTime, ms: entry.duration });
    }
  }).observe({ type: 'longtask', buffered: true });
  window.atlasPerfLongTasks = longTasks;

  window.atlasPerfFiles = (end = performance.now()) =>
    performance
      .getEntriesByType('resource')
      .filter((entry) => entry.responseEnd <= end)
      .map((entry) => new URL(entry.name).pathname)
      .filter((path) => path.startsWith('/releases/'))
      .map(decodeURIComponent);
  window.atlasPerfTransfer = (end = performance.now()) => {
    const totals = { app: { encoded: 0, decoded: 0 }, release: { encoded: 0, decoded: 0 } };
    for (const entry of [
      ...performance.getEntriesByType('navigation'),
      ...performance.getEntriesByType('resource'),
    ]) {
      if (entry.responseEnd > end) continue;
      const group = new URL(entry.name).pathname.startsWith('/releases/')
        ? totals.release
        : totals.app;
      group.encoded += entry.encodedBodySize;
      group.decoded += entry.decodedBodySize;
    }
    return {
      ...totals,
      total: {
        encoded: totals.app.encoded + totals.release.encoded,
        decoded: totals.app.decoded + totals.release.decoded,
      },
    };
  };
  window.atlasPerfWaterfall = (end = performance.now()) =>
    performance
      .getEntriesByType('resource')
      .filter((entry) => entry.responseEnd <= end)
      .map((entry) => ({
        path: decodeURIComponent(new URL(entry.name).pathname),
        encodedBytes: entry.encodedBodySize,
        decodedBytes: entry.decodedBodySize,
      }));
  const first = () => {
    const atlas = window.__atlas;
    if (!atlas?.ready || !atlas.renderedFrames) {
      requestAnimationFrame(first);
      return;
    }
    // A subsequent rAF follows the renderer submission and a browser paint opportunity.
    requestAnimationFrame(() => {
      const ms = performance.now();
      window.atlasPerfPaint = {
        ms,
        bytes: window.atlasPerfTransfer(ms),
        tileCount: atlas.tileCount,
        initialLens: atlas.lens,
        buffers: atlas.bufferBytes,
        releaseId: atlas.releaseId,
        files: window.atlasPerfFiles(ms),
      };
    });
  };
  requestAnimationFrame(first);
}

async function measureFrames(page, dense, maxZoom, seam) {
  return await page.evaluate(
    async ({ dense, maxZoom, seam }) => {
      const atlas = window.__atlas;
      const fit = atlas.view;
      const phases = [
        ['fit', fit],
        [
          'mid',
          { x: dense[0], y: dense[1], zoom: Math.max(fit.zoom, Math.sqrt(fit.zoom * maxZoom)) },
        ],
        ['max', { x: dense[0], y: dense[1], zoom: maxZoom }],
      ];
      const measure = (name, frames, moveView) =>
        new Promise((resolve, reject) => {
          const times = [];
          let previous;
          let start;
          let frame = 0;
          let peakGpuBuffers = 0;
          let peakTypedArrays = 0;
          let peakLineWorkingSet = 0;
          let peakReliefTextures = 0;
          let missingFrames = 0;
          const move = (now) => {
            start ??= now;
            if (previous !== undefined) times.push(now - previous);
            previous = now;
            const buffers = atlas.bufferBytes;
            peakGpuBuffers = Math.max(peakGpuBuffers, buffers?.gpuBuffers ?? NaN);
            peakTypedArrays = Math.max(peakTypedArrays, buffers?.typedArrays ?? NaN);
            peakReliefTextures = Math.max(peakReliefTextures, atlas.relief?.textureBytes ?? 0);
            const chunks = atlas.lineChunks;
            if (chunks) {
              peakLineWorkingSet = Math.max(peakLineWorkingSet, chunks.resident + chunks.reserved);
              if (chunks.missing.length) missingFrames++;
            }
            if (times.length >= frames && (name !== 'max' || atlas.lineIdle !== false)) {
              resolve({
                times,
                start,
                end: now,
                buffers,
                peakGpuBuffers,
                peakTypedArrays,
                peakReliefTextures,
                relief: atlas.relief,
                peakLineWorkingSet,
                missingFrames,
                chunks,
              });
              return;
            }
            if (now - start > 60_000) {
              reject(new Error(`The ${name} tour did not settle within 60 seconds`));
              return;
            }
            window.__atlas.setBenchmarkView(moveView(frame++));
            requestAnimationFrame(move);
          };
          requestAnimationFrame(move);
        });
      const results = {};
      for (const [name, view] of phases) {
        const metresPerPixel = 5000 / view.zoom;
        results[name] = await measure(name, 210, (frame) => ({
          x: view.x + Math.sin(frame / 39) * 120 * metresPerPixel,
          y: view.y + Math.sin(frame / 59) * 70 * metresPerPixel,
          zoom: view.zoom,
        }));
      }
      const detail = {
        bytes: window.atlasPerfTransfer(),
        waterfall: window.atlasPerfWaterfall(),
        buffers: atlas.bufferBytes,
      };
      let rapid;
      if (seam) {
        const view = { x: seam.point[0], y: seam.point[1], zoom: maxZoom };
        atlas.setBenchmarkView(view);
        await new Promise((resolve, reject) => {
          const start = performance.now();
          const poll = () => {
            if (atlas.lineIdle && atlas.lineChunks?.level === 'detail') resolve();
            else if (performance.now() - start > 30_000)
              reject(
                new Error(
                  `Seam view did not settle: ${JSON.stringify({
                    view: atlas.view,
                    chunks: atlas.lineChunks,
                    idle: atlas.lineIdle,
                    error: document.querySelector('[role=alert]')?.textContent,
                  })}`,
                ),
              );
            else requestAnimationFrame(poll);
          };
          requestAnimationFrame(() => requestAnimationFrame(poll));
        });
        rapid = await measure('rapid seam pan', 120, (frame) => ({
          ...view,
          [seam.axis]: view[seam.axis] + Math.sin(frame / 4) * 26_000,
        }));
      }
      window.__atlas.setBenchmarkView(fit);
      const start = results.fit.start;
      const end = results.max.end;
      await new Promise((resolve) => setTimeout(resolve, 0));
      return {
        phases: results,
        detail,
        rapid,
        longTasks: window.atlasPerfLongTasks.filter(
          (task) => task.start < end && task.start + task.ms >= start,
        ),
      };
    },
    { dense, maxZoom, seam },
  );
}

// Start at input capture. Wait for both the app draw and the DOM update, then
// sample on the following rAF so Chromium has had a chance to present both.
async function measureUpdate(target, eventTarget, eventType, action, attribute) {
  const page = target.page();
  await target.evaluate(
    (node, { eventTarget, eventType, attribute }) => {
      const read = () => (attribute ? node.getAttribute(attribute) : node.textContent);
      const initial = read();
      const input = eventTarget ? document.querySelector(eventTarget) : node;
      window.atlasPerfUpdate = new Promise((resolve, reject) => {
        input.addEventListener(
          eventType,
          () => {
            const started = performance.now();
            const frame = window.__atlas.renderedFrames;
            function check() {
              if (read() !== initial && window.__atlas.renderedFrames > frame) {
                requestAnimationFrame(() => resolve(performance.now() - started));
              } else if (performance.now() - started > 15_000) {
                reject(new Error(`No presented update after ${eventType}`));
              } else requestAnimationFrame(check);
            }
            requestAnimationFrame(check);
          },
          { capture: true, once: true },
        );
      });
      window.atlasPerfUpdate.catch(() => {});
    },
    { eventTarget, eventType, attribute },
  );
  await action();
  return page.evaluate(() => window.atlasPerfUpdate);
}

async function measureSelection(page, tileKeys) {
  const map = page.locator('.map-canvas');
  await page
    .locator('.zoom-tools button')
    .filter({ has: page.locator('.fit-icon') })
    .click();
  await map.focus();
  await page.keyboard.press('ArrowRight');
  const tile = page.locator('.inspector .tile-id');
  await tile.waitFor();
  const [q, r] = (await page.evaluate(() => window.__atlas.selected)).split('_').map(Number);
  const keys = selectionKeys.find(([direction]) => {
    const next = neighbour(q, r, direction);
    return tileKeys.has(tileKey(next.q, next.r));
  });
  if (!keys) throw new Error('The initial tile needs a neighbour to measure selection moves.');
  const times = [];
  for (let move = 0; move < 20; move++) {
    times.push(
      await measureUpdate(tile, '.map-canvas', 'keydown', () =>
        page.keyboard.press(keys[1 + (move % 2)]),
      ),
    );
  }
  return times;
}

async function measureLenses(page, lenses, initialLens) {
  const ordered = lenses.filter(({ id }) => id !== initialLens);
  if (!ordered.length) return [];
  // A derived start lens (`--lens yields`) is not in the release catalogue.
  const initial = lenses.find(({ id }) => id === initialLens);
  if (initial) ordered.push(initial);
  const trigger = page.locator('.lens-menu-trigger');
  const menu = page.locator('#lens-menu');
  const open = async (label) => {
    await trigger.click();
    return menu.getByRole('button', { name: label.en, exact: true });
  };
  for (const { id, label } of ordered) {
    const button = await open(label);
    await button.click();
    await page.waitForFunction((lens) => window.__atlas.lens === lens, id);
  }
  const times = [];
  for (const { id, label } of ordered) {
    const button = await open(label);
    const ms = await measureUpdate(button, null, 'click', () => button.click(), 'aria-pressed');
    times.push({ id, ms });
  }
  return times;
}

async function measureExplorerStep(button, step, expectedRows) {
  await button.evaluate(
    (node, { step, expectedRows }) => {
      const done = {
        open: () => {
          const grid = document.querySelector('#atlas-explorer [role=grid]');
          return (
            grid?.getAttribute('aria-rowcount') === String(expectedRows + 1) &&
            grid.querySelector('.entry')
          );
        },
        sort: () => node.closest('[role=columnheader]')?.getAttribute('aria-sort') === 'ascending',
        scatter: () =>
          document.querySelector('#atlas-explorer .chart canvas')?.width > 0 &&
          document.querySelector('#scatter-note')?.textContent.includes('plotted.'),
      }[step];
      window.atlasPerfExplorer = new Promise((resolve, reject) => {
        node.addEventListener(
          'click',
          () => {
            const start = performance.now();
            function check() {
              if (done()) {
                requestAnimationFrame(() => resolve(performance.now() - start));
              } else if (performance.now() - start > 30_000) {
                reject(new Error(`Explorer did not present ${step} for ${expectedRows} rows`));
              } else requestAnimationFrame(check);
            }
            requestAnimationFrame(check);
          },
          { capture: true, once: true },
        );
      });
      window.atlasPerfExplorer.catch(() => {});
    },
    { step, expectedRows },
  );
  await button.click();
  return button.page().evaluate(() => window.atlasPerfExplorer);
}

async function measureExplorer(page, rows) {
  const panel = page.getByRole('region', { name: 'Explorer', exact: true });
  const open = await measureExplorerStep(
    page.getByRole('button', { name: 'Explorer', exact: true }),
    'open',
    rows,
  );
  const sort = await measureExplorerStep(
    panel.getByRole('button', { name: 'Population people', exact: true }),
    'sort',
    rows,
  );
  const scatter = await measureExplorerStep(
    panel.getByRole('button', { name: 'Scatter plot', exact: true }),
    'scatter',
    rows,
  );
  const plotted = await panel.locator('#scatter-note').innerText();
  return { rows, plotted, open, sort, scatter };
}

const percentile = (values, fraction) => {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const index = (ordered.length - 1) * fraction;
  const lower = Math.floor(index);
  return Number(
    (ordered[lower] + (ordered[Math.ceil(index)] - ordered[lower]) * (index - lower)).toFixed(2),
  );
};
const timing = (values) => ({
  samples: values.length,
  p50: percentile(values, 0.5),
  p95: percentile(values, 0.95),
});
const frameTiming = (values) => ({
  ...timing(values),
  p99: percentile(values, 0.99),
  max: percentile(values, 1),
  over33ms: values.filter((ms) => ms > 33).length,
  over50ms: values.filter((ms) => ms > 50).length,
});

// Runs in Chromium for both the probe and the actual map.
function webGlDetails(canvas) {
  const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  return {
    renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER),
    unmasked: Boolean(info),
    antialias: gl?.getContextAttributes()?.antialias,
  };
}

function isHardware({ renderer, unmasked }) {
  return unmasked && Boolean(renderer) && !softwareRenderer.test(renderer);
}

async function openBrowser(mode) {
  if (mode === 'swiftshader') {
    const browser = await chromium.launch({
      headless: true,
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    });
    return { browser, attempts: [] };
  }
  const attempts = [];
  for (const { name, args } of hardwareBackends) {
    const browser = await chromium.launch({
      channel: 'chromium',
      headless: true,
      args: ['--enable-gpu', '--disable-software-rasterizer', ...args],
    });
    let accepted = false;
    try {
      const page = await browser.newPage({ viewport });
      try {
        await page.setContent('<canvas></canvas>');
        const details = await page.locator('canvas').evaluate(webGlDetails);
        attempts.push({
          backend: name,
          renderer: details.renderer ?? null,
          unmasked: details.unmasked,
        });
        accepted = isHardware(details);
      } finally {
        await page.close();
      }
      if (accepted) return { browser, attempts };
    } finally {
      if (!accepted) await browser.close();
    }
  }
  return { browser: null, attempts };
}

async function benchmark(
  browser,
  url,
  releaseId,
  lenses,
  tileKeys,
  dense,
  screenshot,
  mode,
  rows,
  seam,
  profile,
) {
  const context = await browser.newContext({ locale: 'en-US', viewport, colorScheme });
  try {
    await context.addInitScript(observePaint);
    await context.addInitScript(
      (theme) => localStorage.setItem('atlas4x.theme', theme),
      colorScheme,
    );
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const encodings = new Set();
    page.on('response', (response) => {
      const encoding = response.headers()['content-encoding'];
      if (encoding) encodings.add(encoding);
    });
    await page.goto(url, { waitUntil: 'commit' });
    await page.waitForFunction(
      () => window.atlasPerfPaint ?? document.querySelector('[role=alert]'),
      undefined,
      { timeout: 60_000 },
    );
    const paint = await page.evaluate(() => window.atlasPerfPaint);
    if (!paint) throw new Error(await page.getByRole('alert').innerText());
    if (paint.releaseId !== releaseId)
      throw new Error(`Expected release ${releaseId}, got ${paint.releaseId}`);
    const actualTheme = await page.locator('html').getAttribute('data-theme');
    if (actualTheme !== colorScheme)
      throw new Error(`Expected ${colorScheme} theme, got ${actualTheme}`);
    const heapAtPaint = await cdp.send('Runtime.getHeapUsage');
    await cdp.send('HeapProfiler.collectGarbage');
    const heapAfterGC = await cdp.send('Runtime.getHeapUsage');

    await page.waitForFunction(() => window.__atlas.lineIdle !== false);
    await page.waitForLoadState('networkidle');
    const idle = await page.evaluate(() => ({
      ms: performance.now(),
      bytes: window.atlasPerfTransfer(),
      buffers: window.__atlas.bufferBytes,
      files: window.atlasPerfFiles(),
      relief: window.__atlas.relief,
    }));
    const details = await page.locator('canvas').evaluate(webGlDetails);
    const { renderer, antialias } = details;
    if (mode === 'hardware' ? !isHardware(details) : !/swiftshader/i.test(renderer ?? '')) {
      throw new Error(`Expected ${mode} WebGL on the map, got ${renderer ?? 'no WebGL'}`);
    }
    if (screenshot) await page.screenshot({ path: screenshot });
    const fit = await page.evaluate(() => window.__atlas.view);
    if (profile) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.start');
    }
    const tour = await measureFrames(page, dense, Math.max(240, fit.zoom * 8), seam);
    if (profile) {
      const { profile: data } = await cdp.send('Profiler.stop');
      await writeFile(profile, JSON.stringify(data));
    }
    await page.waitForFunction(() => window.__atlas.lineIdle !== false);
    const detailBuffers = await page.evaluate(() => window.__atlas.bufferBytes);
    const reliefAfterTour = await page.evaluate(() => window.__atlas.relief);
    await cdp.send('HeapProfiler.collectGarbage');
    const heapAfterTour = await cdp.send('Runtime.getHeapUsage');
    const selection = await measureSelection(page, tileKeys);
    const lens = await measureLenses(page, lenses, paint.initialLens);
    const explorer = rows ? await measureExplorer(page, rows) : null;
    await cdp.send('HeapProfiler.collectGarbage');
    const heapAfterInteractions = await cdp.send('Runtime.getHeapUsage');
    return {
      paint,
      heapAtPaint,
      heapAfterGC,
      heapAfterTour,
      heapAfterInteractions,
      idle,
      renderer,
      antialias,
      tour,
      detailBuffers,
      reliefAfterTour,
      selection,
      lens,
      explorer,
      encodings: [...encodings],
    };
  } finally {
    await context.close();
  }
}

function chunkSeam(dense, bbox, chunkSize) {
  return [
    { axis: 'x', spacing: chunkSize * WIDTH, origin: -0.25 * WIDTH },
    { axis: 'y', spacing: chunkSize * ROW_SPACING, origin: -0.5 * ROW_SPACING },
  ]
    .map(({ axis, spacing, origin }, i) => {
      const coordinate = Math.round((dense[i] - origin) / spacing) * spacing + origin;
      const point = [...dense];
      point[i] = coordinate;
      return {
        axis,
        point,
        distance: Math.abs(coordinate - dense[i]),
        margin: Math.min(coordinate - bbox[i], bbox[2 + i] - coordinate),
      };
    })
    .filter(({ margin }) => margin > 30_000)
    .sort((a, b) => a.distance - b.distance)[0];
}

async function measureDeepLink(browser, url, dense) {
  const context = await browser.newContext({ locale: 'en-US', viewport, colorScheme });
  try {
    await context.addInitScript(observePaint);
    await context.addInitScript(
      (theme) => localStorage.setItem('atlas4x.theme', theme),
      colorScheme,
    );
    const page = await context.newPage();
    const entry = new URL(url);
    entry.searchParams.set('view', [...dense, 240].join(','));
    await page.goto(entry.href, { waitUntil: 'commit' });
    await page.waitForFunction(
      () => window.atlasPerfPaint && window.__atlas?.lineChunks?.level === 'detail',
    );
    return await page.evaluate(async () => {
      const atlas = window.__atlas;
      const peak = {
        typedArrays: window.atlasPerfPaint.buffers.typedArrays,
        gpuBuffers: window.atlasPerfPaint.buffers.gpuBuffers,
        lineWorkingSet: 0,
      };
      return await new Promise((resolve, reject) => {
        function sample() {
          const buffers = atlas.bufferBytes;
          const chunks = atlas.lineChunks;
          peak.typedArrays = Math.max(peak.typedArrays, buffers.typedArrays);
          peak.gpuBuffers = Math.max(peak.gpuBuffers, buffers.gpuBuffers);
          peak.lineWorkingSet = Math.max(peak.lineWorkingSet, chunks.resident + chunks.reserved);
          if (atlas.lineIdle) {
            requestAnimationFrame(() =>
              resolve({
                paint: window.atlasPerfPaint,
                completeMs: performance.now(),
                transfer: window.atlasPerfTransfer(),
                chunks: atlas.lineChunks,
                peak,
              }),
            );
          } else if (performance.now() > 30_000)
            reject(new Error('Deep-link chunks did not settle'));
          else requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      });
    });
  } finally {
    await context.close();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      release: { type: 'string' },
      alias: { type: 'string' },
      renderer: { type: 'string', default: 'swiftshader' },
      runs: { type: 'string', default: '5' },
      encoding: { type: 'string', default: 'br' },
      lod: { type: 'boolean' },
      screenshot: { type: 'string' },
      theme: { type: 'string', default: 'dark' },
      build: { type: 'string' },
      precompress: { type: 'boolean' },
      explorer: { type: 'boolean' },
      'chunk-tour': { type: 'boolean' },
      center: { type: 'string' },
      lens: { type: 'string' },
      'cpu-profile': { type: 'string' },
    },
  });
  const releaseId = values.release;
  const mode = values.renderer;
  const entry = values.alias ?? releaseId;
  const safeId = /^[a-zA-Z0-9][a-zA-Z0-9.+_-]*$/;
  const runs = Number(values.runs);
  const port = Number(process.env.ATLAS_WEB_PORT || 47342);
  if (
    !releaseId ||
    !safeId.test(releaseId) ||
    !safeId.test(entry) ||
    !['swiftshader', 'hardware'].includes(mode) ||
    !Number.isSafeInteger(runs) ||
    runs < 1 ||
    !Object.hasOwn(compress, values.encoding) ||
    !['dark', 'light'].includes(values.theme)
  ) {
    throw new Error(
      'Usage: npm run perf -- --release <id|stress|austria-synthetic> [--alias <name>] [--renderer swiftshader|hardware] [--runs 5] [--encoding br|gzip] [--lod] [--screenshot <path>] [--build <browser-dist>] [--theme dark|light] [--precompress] [--explorer] [--chunk-tour] [--cpu-profile <path>] [--center x,y] [--lens <id>]',
    );
  }
  colorScheme = values.theme;

  const synthetic =
    releaseId === STRESS_RELEASE
      ? stressRelease()
      : releaseId === AUSTRIA_RELEASE
        ? austriaRelease({ lod: values.lod })
        : null;
  const releaseDir = new URL(`${encodeURIComponent(releaseId)}/`, releases);
  const readRelease = async (path) => {
    const segments = path.split('/');
    if (
      !segments.every(
        (segment) => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(segment) || safeChunkFile.test(segment),
      )
    ) {
      throw new Error('Invalid release path');
    }
    if (synthetic) {
      if (!Object.hasOwn(synthetic, path)) throw Object.assign(new Error(path), { code: 'ENOENT' });
      return synthetic[path];
    }
    return readFile(new URL(segments.map(encodeURIComponent).join('/'), releaseDir));
  };
  const lenses = JSON.parse(await readRelease('lenses.json'));
  const { q, r } = JSON.parse(await readRelease('tiles/index.json'));
  const tileKeys = new Set(q.map((value, i) => tileKey(value, r[i])));
  const { files, bbox, extensions } = JSON.parse(await readRelease('manifest.json'));
  const rows = values.explorer
    ? JSON.parse(await readRelease('explorer/catalog.json')).levels.find(
        ({ id }) => id === 'municipality',
      )?.count
    : null;
  if (values.explorer && !rows) throw new Error('--explorer needs a municipality Explorer table.');
  const bins = new Map();
  for (const path of Object.keys(files).filter((file) => /^lines\/[^/]+\.json$/.test(file))) {
    const { features } = JSON.parse(await readRelease(path));
    for (const { coords } of features)
      for (const [x, y] of coords) {
        const key = tileKey(Math.floor(x / 25_000), Math.floor(y / 25_000));
        bins.set(key, (bins.get(key) ?? 0) + 1);
      }
  }
  const centerOption = values.center?.split(',').map(Number);
  if (values.center && (centerOption.length !== 2 || !centerOption.every(Number.isFinite))) {
    throw new Error('--center needs "x,y" in EPSG:3035 metres');
  }
  const dense =
    centerOption ??
    [...bins]
      .sort((a, b) => b[1] - a[1])[0]?.[0]
      .split('_')
      .map((coordinate) => (Number(coordinate) + 0.5) * 25_000) ??
    center(q[q.length >> 1], r[r.length >> 1]);
  const seam =
    values['chunk-tour'] &&
    extensions?.mapView &&
    chunkSeam(dense, bbox, extensions.mapView.lines.chunkSize);
  if (values['chunk-tour'] && !seam)
    throw new Error('--chunk-tour needs map-view sidecars and an interior seam.');
  const build = values.build ? pathToFileURL(resolve(values.build) + sep) : browserDist;
  const lensParam = values.lens ? `&lens=${encodeURIComponent(values.lens)}` : '';
  const entryUrl = `/?release=${encodeURIComponent(entry)}${lensParam}&benchmark`;
  const server = await startServer(
    port,
    releaseId,
    readRelease,
    values.encoding,
    build,
    values.precompress ? ['manifest.json', ...Object.keys(files)] : null,
  );
  try {
    const { browser, attempts } = await openBrowser(mode);
    if (!browser) {
      console.log(
        JSON.stringify(
          {
            release: releaseId,
            rendererMode: mode,
            theme: colorScheme,
            renderer: null,
            status: 'unmeasured',
            reason: 'No hardware WebGL renderer available in headless Chromium',
            attempts,
            entryUrl,
            runs: 0,
          },
          null,
          2,
        ),
      );
      return;
    }
    try {
      const samples = [];
      const url = `http://127.0.0.1:${port}${entryUrl}`;
      for (let run = 0; run < runs; run++) {
        samples.push(
          await benchmark(
            browser,
            url,
            releaseId,
            lenses,
            tileKeys,
            dense,
            run === 0 ? values.screenshot : undefined,
            mode,
            rows,
            seam,
            run === 0 ? values['cpu-profile'] : undefined,
          ),
        );
        if (seam) samples.at(-1).deep = await measureDeepLink(browser, url, dense);
        console.error(
          `${releaseId} run ${run + 1}/${runs}: ${(
            1000 /
            percentile(
              Object.values(samples.at(-1).tour.phases).flatMap(({ times }) => times),
              0.5,
            )
          ).toFixed(1)} fps median`,
        );
      }
      const phases = Object.keys(samples[0].tour.phases);
      const framesFor = (phase) => samples.flatMap(({ tour }) => tour.phases[phase].times);
      const frames = phases.flatMap(framesFor);
      const peakGpuBuffers = Math.max(
        ...samples.flatMap(({ paint, idle, tour, detailBuffers, deep }) => [
          paint.buffers?.gpuBuffers ?? NaN,
          idle.buffers?.gpuBuffers ?? NaN,
          detailBuffers?.gpuBuffers ?? NaN,
          ...Object.values(tour.phases).map(({ peakGpuBuffers }) => peakGpuBuffers),
          ...(deep ? [deep.peak.gpuBuffers, tour.rapid.peakGpuBuffers] : []),
        ]),
      );
      const gpuBufferBudget = {
        peakBytes: peakGpuBuffers,
        capBytes: gpuBufferCapBytes,
        passed: Number.isFinite(peakGpuBuffers) && peakGpuBuffers <= gpuBufferCapBytes,
      };
      const peakTypedArrays = Math.max(
        ...samples.flatMap(({ paint, idle, tour, detailBuffers, deep }) => [
          paint.buffers?.typedArrays ?? NaN,
          idle.buffers?.typedArrays ?? NaN,
          detailBuffers?.typedArrays ?? NaN,
          ...Object.values(tour.phases).map(({ peakTypedArrays }) => peakTypedArrays),
          ...(deep ? [deep.peak.typedArrays, tour.rapid.peakTypedArrays] : []),
        ]),
      );
      const typedArrayBudget = {
        peakBytes: peakTypedArrays,
        capBytes: typedArrayCapBytes,
        passed: Number.isFinite(peakTypedArrays) && peakTypedArrays <= typedArrayCapBytes,
      };
      const switches = samples.flatMap(({ lens }) => lens);
      const longTasks = samples.flatMap(({ tour }) => tour.longTasks.map(({ ms }) => ms));
      const median = (read) => percentile(samples.map(read), 0.5);
      const transfer = (phase) =>
        Object.fromEntries(
          ['app', 'release', 'total'].map((group) => [
            group,
            Object.fromEntries(
              ['encoded', 'decoded'].map((field) => [
                field,
                median((sample) => sample[phase].bytes[group][field]),
              ]),
            ),
          ]),
        );
      console.log(
        JSON.stringify(
          {
            release: releaseId,
            entryUrl,
            status: 'measured',
            rendererMode: mode,
            theme: colorScheme,
            attempts,
            gpuBufferBudget,
            typedArrayBudget,
            tileCount: samples[0].paint.tileCount,
            runs,
            lod: !!values.lod,
            browser: `Chromium ${browser.version()} (headless)`,
            renderer: samples[0].renderer,
            antialias: samples[0].antialias,
            server: {
              encoding: samples[0].encodings,
              host: 'loopback HTTP',
              app: 'benchmark build',
              precompressed: Boolean(values.precompress),
            },
            viewport,
            firstPaint: {
              ms: median(({ paint }) => paint.ms),
              transfer: transfer('paint'),
              files: samples[0].paint.files,
            },
            idle: {
              ms: median(({ idle }) => idle.ms),
              transfer: transfer('idle'),
              files: samples[0].idle.files,
            },
            afterMax: {
              transfer: median(({ tour }) => tour.detail.bytes.total.encoded),
              waterfall: samples[0].tour.detail.waterfall,
            },
            jsHeapBytes: {
              method: 'CDP Runtime.getHeapUsage.usedSize',
              firstPaint: median(({ heapAtPaint }) => heapAtPaint.usedSize),
              firstPaintAfterGC: median(({ heapAfterGC }) => heapAfterGC.usedSize),
              afterTourGC: median(({ heapAfterTour }) => heapAfterTour.usedSize),
              afterInteractionsGC: median(
                ({ heapAfterInteractions }) => heapAfterInteractions.usedSize,
              ),
              backingStorageAfterGC: median(
                ({ heapAfterGC }) => heapAfterGC.backingStorageSize ?? 0,
              ),
            },
            bufferBytes: {
              firstPaint: samples[0].paint.buffers,
              idle: samples[0].idle.buffers,
              maxZoom: samples[0].tour.phases.max.buffers,
              afterTour: samples[0].detailBuffers,
            },
            relief: {
              idle: samples[0].idle.relief ?? null,
              phases: Object.fromEntries(
                phases.map((phase) => [
                  phase,
                  {
                    peakTextureBytes: Math.max(
                      ...samples.map(({ tour }) => tour.phases[phase].peakReliefTextures),
                    ),
                    status: samples[0].tour.phases[phase].relief ?? null,
                  },
                ]),
              ),
              afterTour: samples[0].reliefAfterTour ?? null,
            },
            tour: {
              denseCenter: dense,
              ...frameTiming(frames),
              phases: Object.fromEntries(
                phases.map((phase) => [phase, frameTiming(framesFor(phase))]),
              ),
              longTasks: { count: longTasks.length, maxMs: percentile(longTasks, 1) },
            },
            ...(seam && {
              chunkTour: {
                seam,
                rapid: frameTiming(samples.flatMap(({ tour }) => tour.rapid.times)),
                missingFrames: samples.reduce((sum, { tour }) => sum + tour.rapid.missingFrames, 0),
                maxZoomMissingAfterSettle: samples.flatMap(
                  ({ tour }) => tour.phases.max.chunks.missing,
                ),
                deepLinks: samples.map(({ deep }) => deep),
              },
            }),
            selectionMs: timing(samples.flatMap(({ selection }) => selection)),
            cachedLensSwitchMs: {
              ...timing(switches.map(({ ms }) => ms)),
              byLens: Object.fromEntries(
                lenses.map(({ id }) => [
                  id,
                  timing(switches.filter((sample) => sample.id === id).map(({ ms }) => ms)),
                ]),
              ),
            },
            ...(rows && {
              explorerMs: Object.fromEntries(
                ['open', 'sort', 'scatter'].map((step) => [
                  step,
                  timing(samples.map(({ explorer }) => explorer[step])),
                ]),
              ),
            }),
            samples: samples.map(
              ({
                paint,
                idle,
                heapAfterGC,
                heapAfterTour,
                heapAfterInteractions,
                tour,
                detailBuffers,
                selection,
                lens,
                explorer,
              }) => ({
                firstPaintMs: paint.ms,
                firstPaintTransfer: paint.bytes,
                idleTransfer: idle.bytes,
                afterMaxTransfer: tour.detail.bytes,
                heapAfterPaintGC: heapAfterGC.usedSize,
                heapAfterTourGC: heapAfterTour.usedSize,
                heapAfterInteractionsGC: heapAfterInteractions.usedSize,
                phaseBufferPeaks: Object.fromEntries(
                  Object.entries(tour.phases).map(([phase, sample]) => [
                    phase,
                    {
                      gpuBuffers: sample.peakGpuBuffers,
                      typedArrays: sample.peakTypedArrays,
                      lineWorkingSet: sample.peakLineWorkingSet,
                      missingFrames: sample.missingFrames,
                    },
                  ]),
                ),
                bufferBytes: {
                  firstPaint: paint.buffers,
                  idle: idle.buffers,
                  afterMax: tour.detail.buffers,
                  afterTour: detailBuffers,
                },
                tour: frameTiming(Object.values(tour.phases).flatMap(({ times }) => times)),
                selectionMs: timing(selection),
                cachedLensSwitchMs: timing(lens.map(({ ms }) => ms)),
                explorer,
                ...(tour.rapid && { rapid: { ...tour.rapid, times: undefined } }),
              }),
            ),
          },
          null,
          2,
        ),
      );
      const failedBudgets = [
        ['GPU buffer', gpuBufferBudget],
        ['Typed-array', typedArrayBudget],
      ].filter(([, budget]) => !budget.passed);
      if (failedBudgets.length) {
        throw new Error(
          failedBudgets
            .map(
              ([name, { peakBytes, capBytes }]) =>
                `${name} budget exceeded or unmeasured: ${peakBytes} / ${capBytes} bytes`,
            )
            .join('\n'),
        );
      }
      if (
        seam &&
        samples.some(
          ({ tour, deep }) =>
            tour.phases.max.chunks.missing.length ||
            deep.chunks.missing.length ||
            tour.rapid.missingFrames,
        )
      ) {
        throw new Error('Missing line chunks on the warmed seam pan or after the view settled');
      }
    } finally {
      await browser.close();
    }
  } finally {
    server.close();
  }
}

await main().catch((error) => {
  console.error(error.stack);
  process.exitCode = 1;
});
