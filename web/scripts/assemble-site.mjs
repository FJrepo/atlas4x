import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { fogTiles } from '../src/app/core/release/tile-coverage.ts';
import { legalDetails, legalOptions, legalPage, renderLegal } from './legal.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const data = join(root, 'data');
const hash = (bytes, encoding = 'hex') => createHash('sha256').update(bytes).digest(encoding);
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const releaseJson = (bytes) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
const releaseId = /^at-\d+\.\d+\+rules-\d+\.\d+\.\d+(?:\.r(?:[2-9]|[1-9]\d+))?-public$/;

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function write(path, bytes) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes, { flag: 'wx' });
}

function jsonBytes(value) {
  return Buffer.from(JSON.stringify(value, null, 2) + '\n');
}

function* files(dir, prefix = '') {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) yield* files(join(dir, entry.name), path + '/');
    else if (entry.isFile()) yield path;
    else throw new Error(`Unexpected link or special file ${path}`);
  }
}

export function readRegular(base, path) {
  const parts = path.split('/');
  const name = parts.pop();
  for (const part of parts) {
    base = join(base, part);
    requireCondition(lstatSync(base).isDirectory(), `Not a regular directory for ${path}`);
  }
  const file = join(base, name);
  requireCondition(lstatSync(file).isFile(), `Not a regular file: ${path}`);
  return readFileSync(file);
}

// Keep the URL decision in the document so pinned archive visits do not speculate on
// another edition. The script body is constant; only copyRelease-verified paths are data.
const preloadEdition = `{
  const { edition, files, en, de, close } = document.currentScript.dataset;
  const query = new URLSearchParams(location.search);
  const view = query.get('view')?.split(',').map(Number);
  const requested = query.get('release')?.replaceAll(' ', '+') ?? null;
  const warm = () => {
    const startup = window.atlasEditionRequests = {};
    if (requested !== edition && requested !== null && requested !== 'at-public') return;
    const base = '/releases/' + encodeURIComponent(edition) + '/';
    startup.url = base + 'manifest.json';
    startup.manifest = (async () => {
      if (requested !== edition) {
        startup.aliases = fetch('/releases/aliases.json', {cache:'no-cache'});
        const aliases = await startup.aliases;
        if (!aliases.ok || (await aliases.clone().json())['at-public'] !== edition) return;
      }
      return fetch(startup.url);
    })().then(async response => {
      if (!response?.ok) return response;
      startup.manifestBytes = await response.arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', startup.manifestBytes));
      if (Array.from(digest, b => b.toString(16).padStart(2,'0')).join('') !== expected) return response;
      for (let file of files.split(' ').filter(Boolean)) {
        if (view?.length === 3 && view[2] >= 45 && file === 'features/lake-overview.json') file = 'features/lake-shapes.json';
        const link = document.createElement('link');
        link.rel = 'preload';
        link.as = 'fetch';
        link.crossOrigin = 'anonymous';
        link.href = base + file;
        document.head.append(link);
      }
      return response;
    });
    return startup.manifest;
  };
  const expected = document.currentScript.dataset.digest;
  void warm()?.catch(() => {});
  const valid = value => value === 'de' || value === 'en';
  let lang = query.get('lang');
  if (!valid(lang)) {
    try { lang = localStorage.getItem('atlas4x.language'); } catch {}
  }
  if (!valid(lang)) lang = navigator.language.toLowerCase().startsWith('de') ? 'de' : 'en';
  const dictionary = document.createElement('link');
  dictionary.rel = 'modulepreload';
  dictionary.href = lang === 'de' ? de : en;
  document.head.append(dictionary);
  if (view?.length === 3 && view.every(Number.isFinite) && view[2] >= 12) {
    for (const file of close.split(' ')) {
      const link = document.createElement('link');
      link.rel = 'modulepreload';
      link.href = '/' + file;
      document.head.append(link);
    }
  }
}`;

export function editionHints(manifest, dictionaries, close, digest) {
  const files = [
    'tiles/terrain.class.json',
    'tiles/index.json',
    'metrics.json',
    'lenses.json',
    'admin/units.json',
    manifest.extensions?.mapView ? 'view/places.json' : 'tiles/fragments.json',
    manifest.files['features/lakes.json'] ? 'features/lakes.json' : 'tiles/lake-features.json',
    manifest.files['features/lake-overview.json']
      ? 'features/lake-overview.json'
      : 'features/lake-shapes.json',
  ].filter((path) => Object.hasOwn(manifest.files, path));
  return `<script data-close="${close.join(' ')}" data-en="/${dictionaries.en}" data-de="/${dictionaries.de}" data-edition="${manifest.releaseId}" data-digest="${digest}" data-files="${files.join(' ')}">${preloadEdition}</script>`;
}

function contentSecurityHeaders(index) {
  // The reviewed pre-paint theme and Angular's critical CSS helper, respectively.
  // A changed body or an extra script requires review before it can enter script-src.
  const approved = [
    hash(preloadEdition, 'base64'),
    'yCs5q8NRyWKAGDEedAIylfmowmhmRdJ5ND5Fp0DedHY=',
    'LMY6wYoFV9I4wWzxaq1N/dTpl4iurQktw706UCHK3vM=',
  ];
  const { window } = new JSDOM(index);
  const hashes = Array.from(window.document.querySelectorAll('script:not([src])'), (script) =>
    hash(script.textContent, 'base64'),
  );
  window.close();
  requireCondition(
    hashes.length === approved.length && approved.every((digest) => hashes.includes(digest)),
    'Unexpected inline scripts in the built index.html',
  );
  const sources = hashes.map((digest) => `'sha256-${digest}'`).join(' ');

  return `/*
  Content-Security-Policy: default-src 'none'; script-src 'self' ${sources}; script-src-attr 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; font-src 'self'; media-src 'self'; manifest-src 'self'; base-uri 'self'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-write=(self)
  Strict-Transport-Security: max-age=31536000

/
  Cache-Control: no-cache

/index.html
  Cache-Control: no-cache

/legal/*
  Cache-Control: no-cache

/releases/aliases.json
  Cache-Control: no-cache

/releases/index.json
  Cache-Control: no-cache

/s/index.json
  Cache-Control: no-cache
`;
}

export function licenceHeaders(licences) {
  const plainText = [
    '/LICENSE',
    '/LICENSE-ASSETS',
    ...licences.filter((path) => !extname(path)).map((path) => '/LICENSES/' + path),
    '/voice-packs/:edition/LICENSE-ASSETS',
  ];
  return (
    plainText.map((path) => `\n${path}\n  Content-Type: text/plain; charset=utf-8\n`).join('') +
    '\n/THIRD-PARTY-NOTICES.md\n  Content-Type: text/markdown; charset=utf-8\n'
  );
}

export function zipRedirects(ids, githubRepo) {
  return (
    ids
      .flatMap((id) => {
        // Cloudflare Pages matches redirect sources against the literal request path: a
        // percent-encoded %2B source rule never matches (verified on a Pages preview, 2026-12-01).
        const encoded = encodeURIComponent(id);
        const target = `https://github.com/${githubRepo}/releases/download/${encoded}/atlas4x-odbl.zip`;
        return [`/releases/${encoded.replaceAll('%2B', '+')}.zip ${target} 302`];
      })
      .join('\n') + '\n'
  );
}

// Discover the code for the default map from this build's static imports. Dynamic imports
// inside these entries belong to later interactions and are deliberately left on demand.
function staticModules(dist, outputs, roots) {
  const files = new Set(
    roots.map((entry) => {
      const file = Object.keys(outputs).find((path) => outputs[path].entryPoint === entry);
      requireCondition(file, `Missing startup entry ${entry} in Angular build stats`);
      return file;
    }),
  );
  for (const file of files) {
    requireCondition(
      /^[\w-]+\.js$/.test(file) && existsSync(join(dist, 'browser', file)),
      `Invalid startup module ${file}`,
    );
    for (const dependency of outputs[file].imports) {
      if (dependency.kind === 'import-statement') files.add(dependency.path);
    }
  }
  return [...files];
}

export function socialMetadata(index, origin) {
  for (const [attribute, name, path] of [
    ['property', 'og:url', '/'],
    ['property', 'og:image', '/og-image.png'],
    ['name', 'twitter:image', '/og-image.png'],
  ]) {
    const tag = `${attribute}="${name}" content="${path}"`;
    requireCondition(index.includes(tag), `Missing ${name} in built index`);
    index = index.replace(tag, `${attribute}="${name}" content="${new URL(path, origin).href}"`);
  }
  return index;
}

function copyBrowser(stage, advisors, manifest, origin) {
  const dist = join(root, 'web/dist/atlas4x');
  const browser = join(dist, 'browser');
  const { outputs } = json(join(dist, 'browser-stats.json'));
  const startup = staticModules(dist, outputs, ['src/main.ts', 'src/app/map/pixi-map-renderer.ts']);
  const close = staticModules(dist, outputs, [
    'src/app/map/pixi-terrain-art.ts',
    'src/app/map/pixi-lines.ts',
  ]).filter((file) => !startup.includes(file));
  const dictionaries = Object.fromEntries(
    ['en', 'de'].map((lang) => {
      const file = Object.keys(outputs).find(
        (path) => outputs[path].entryPoint === `src/assets/i18n/${lang}.json`,
      );
      requireCondition(file && /^[\w-]+\.js$/.test(file), `Missing ${lang} dictionary chunk`);
      return [lang, file];
    }),
  );
  const editionPath = join(stage, 'releases', manifest.releaseId);
  const digest = hash(readRegular(editionPath, 'manifest.json'));
  const tiles = json(join(editionPath, 'tiles/index.json'));
  const shares = Object.hasOwn(manifest.files, 'tiles/country-shares.json')
    ? json(join(editionPath, 'tiles/country-shares.json'))
    : undefined;
  const fog = fogTiles(tiles, manifest.countries, shares);
  const credits = json(join(editionPath, 'credits.json'));
  const populated = (path) =>
    Object.hasOwn(manifest.files, path) && json(join(editionPath, path)).length > 0;
  const summary = JSON.stringify({
    releaseId: manifest.releaseId,
    digest,
    features: {
      wonders: populated('tiles/wonder-features.json'),
      unesco: populated('tiles/unesco-features.json'),
    },
    fogExceptions: fog.flatMap((value, i) => (value !== (tiles.role[i] !== 'full') ? [i] : [])),
    sources: credits.map((credit) => credit.source),
    osm: credits.find((credit) => credit.source === 'osm'),
  })
    .replaceAll('&', '&amp;')
    .replaceAll("'", '&#39;')
    .replaceAll('<', '&lt;');
  const reserved =
    /^(?:releases|voice-packs|functions|s|legal)(?:\/|$)|^[_\.]|^(?:404\.html|3rdpartylicenses\.txt)$/;
  const portraits = 'assets/advisors/advisors.json';
  for (const path of files(browser)) {
    requireCondition(!reserved.test(path), `Unexpected browser asset ${path}`);
    if (path === portraits) continue;
    const destination = join(stage, path);
    mkdirSync(dirname(destination), { recursive: true });
    if (path === 'index.html') {
      const index = socialMetadata(readFileSync(join(browser, path), 'utf8'), origin);
      const hints = [
        '<link rel="preload" href="/releases/aliases.json" as="fetch" crossorigin="anonymous">',
        editionHints(manifest, dictionaries, close, digest),
        ...startup.map((file) => `<link rel="modulepreload" href="/${file}">`),
        `<meta name="atlas-edition-summary" content='${summary}'>`,
      ];
      write(
        destination,
        index.replace('<meta charset="utf-8">', (charset) => charset + '\n' + hints.join('\n')),
      );
    } else copyFileSync(join(browser, path), destination);
  }
  const licences = [...files(join(root, 'LICENSES'))];
  for (const path of [
    'LICENSE',
    'LICENSE-ASSETS',
    'THIRD-PARTY-NOTICES.md',
    ...licences.map((name) => 'LICENSES/' + name),
  ])
    write(join(stage, path), readRegular(root, path));
  write(join(stage, '3rdpartylicenses.txt'), readRegular(dist, '3rdpartylicenses.txt'));
  write(
    join(stage, '_headers'),
    contentSecurityHeaders(readFileSync(join(stage, 'index.html'), 'utf8')) +
      // Angular hashes these bundles. The publisher requires a new edition ID for
      // changed bytes, including presentation-only changes (releaseRevision).
      ['/main-*', '/chunk-*', '/styles-*', '/worker-*', '/releases/:edition/*']
        .map((path) => `\n${path}\n  Cache-Control: public, max-age=31536000, immutable\n`)
        .join('') +
      licenceHeaders(licences),
  );
  write(
    join(stage, '404.html'),
    '<!doctype html><html lang="en"><meta charset="utf-8"><title>Page not found · Atlas4X</title>' +
      '<h1>Page not found</h1><p><a href="/">Open the Austria map</a></p></html>\n',
  );

  write(join(stage, portraits), readFileSync(advisors));
}

export function copyRelease(stage, id, previous, releases = join(data, 'releases')) {
  const installed = join(releases, id);
  const prior = previous && join(previous, 'releases', id);
  const source = prior && existsSync(prior) ? prior : installed;
  const target = join(stage, 'releases', id);
  requireCondition(
    existsSync(source) && lstatSync(source).isDirectory(),
    `Missing release directory for ${id}`,
  );
  const bytes = readRegular(source, 'manifest.json');
  if (source !== installed && existsSync(installed)) {
    requireCondition(
      bytes.equals(readRegular(installed, 'manifest.json')),
      `Cannot retain ${id}: the previous publisher rewrote its manifest, or the installed copy differs from the deployed edition.`,
    );
  }
  const manifest = releaseJson(bytes);
  requireCondition(
    manifest.releaseId === id && manifest.world === 'at' && manifest.audience === 'public',
    `Invalid public Austria manifest for ${id}`,
  );
  const inventory = 'relief-tiles.json';
  if (Object.hasOwn(manifest.files, inventory)) {
    const payload = readRegular(source, inventory);
    requireCondition(
      payload.length <= 2 * 1024 * 1024 &&
        payload.length === manifest.sizes[inventory] &&
        'sha256:' + hash(payload) === manifest.files[inventory],
      'Invalid relief inventory',
    );
    const shard = releaseJson(payload);
    const keys = Object.keys(shard.files);
    requireCondition(
      keys.length > 0 &&
        keys.length === Object.keys(shard.sizes).length &&
        !Object.keys(manifest.files).some(
          (key) => key.startsWith('relief/') && key.endsWith('.webp'),
        ) &&
        keys.every(
          (key) =>
            /^relief\/(?:(?:normal|ao)\/)?\d+\/-?\d+_-?\d+\.webp$/.test(key) &&
            !Object.hasOwn(manifest.sizes, key) &&
            Number.isSafeInteger(shard.sizes[key]) &&
            shard.sizes[key] > 0,
        ),
      'Invalid relief tile entries',
    );
    Object.assign(manifest.files, shard.files);
    Object.assign(manifest.sizes, shard.sizes);
  }
  for (const path of files(source)) {
    requireCondition(
      path === 'manifest.json' || Object.hasOwn(manifest.files, path),
      `Unlisted file in installed edition: ${id}/${path}`,
    );
  }
  const reliefPath = manifest.extensions?.relief?.index;
  for (const [path, expected] of Object.entries(manifest.files)) {
    requireCondition(
      path !== 'manifest.json' &&
        path.split('/').every((part) => /^[\w.-]+$/.test(part) && part !== '.' && part !== '..'),
      `Unsafe release inventory path: ${path}`,
    );
    const payload = readRegular(source, path);
    requireCondition(
      payload.length === manifest.sizes[path] && `sha256:${hash(payload)}` === expected,
      `Inventory mismatch while copying ${id}/${path}`,
    );
    requireCondition(isReleaseData(path, payload), `Unsupported release payload: ${id}/${path}`);

    if (path === reliefPath) {
      const { generator } = releaseJson(payload);
      requireCondition(
        !generator || !Object.hasOwn(generator, 'device'),
        `${id}/${path} contains generator.device. Publish a redacted release revision with the Java publisher.`,
      );
    }
    write(join(target, path), payload);
  }
  write(join(target, 'manifest.json'), bytes);
}

function isReleaseData(path, payload) {
  switch (extname(path)) {
    case '.json':
      try {
        releaseJson(payload);
        return true;
      } catch {
        return false;
      }
    case '.webp':
      return (
        payload.length >= 20 &&
        payload.toString('latin1', 0, 4) === 'RIFF' &&
        payload.readUInt32LE(4) === payload.length - 8 &&
        ['WEBPVP8 ', 'WEBPVP8L', 'WEBPVP8X'].includes(payload.toString('latin1', 8, 16)) &&
        payload.readUInt32LE(16) > 0 &&
        payload.readUInt32LE(16) <= payload.length - 20
      );
    default:
      return false;
  }
}

export function releaseCatalogue(installed, prior, active, launched, retired = []) {
  requireCondition(Array.isArray(prior), 'Previous release catalogue must be an array.');
  const priorIds = prior.map(({ id }) => id);
  requireCondition(
    new Set(priorIds).size === priorIds.length,
    'Duplicate previous catalogue entries.',
  );
  for (const id of priorIds)
    requireCondition(
      launched.includes(id) || retired.includes(id),
      `Previous edition ${id} requires --launched or --retire`,
    );
  for (const id of retired)
    requireCondition(
      priorIds.includes(id) && id !== active && !launched.includes(id),
      `Invalid retirement: ${id}`,
    );
  const ids = [active, ...new Set(launched.filter((id) => id !== active).sort())];
  return ids.map((id) => {
    requireCondition(
      typeof id === 'string' && releaseId.test(id),
      `Invalid public Austria edition: ${id}`,
    );
    const before = launched.includes(id) && prior.find((entry) => entry.id === id);
    const entries = before ? [before] : installed.filter((entry) => entry.id === id);
    requireCondition(entries.length === 1, `Missing or duplicate index entry for ${id}`);
    const [{ title }] = entries;
    requireCondition(
      typeof title?.en === 'string' && title.en && typeof title.de === 'string' && title.de,
      `Invalid catalogue title for ${id}`,
    );
    return { id, title };
  });
}

function assemble(
  stage,
  active,
  previous,
  githubRepo,
  voices,
  advisors,
  origin,
  launched,
  retired,
  legal,
) {
  const installed = json(join(data, 'releases/index.json'));
  const prior = previous ? json(join(previous, 'releases/index.json')) : [];
  const catalogue = releaseCatalogue(installed, prior, active, launched, retired);
  const ids = catalogue.map(({ id }) => id);
  for (const id of ids) {
    const priorSite = launched.includes(id) && previous;
    copyRelease(stage, id, priorSite);
    const previousVoices = priorSite && join(priorSite, 'voice-packs', id);
    if (previousVoices && existsSync(previousVoices)) copyVoices(stage, id, previousVoices);
    else if (voices && id === active) copyVoices(stage, id, join(data, 'voice-packs', id));
  }
  copyBrowser(stage, advisors, json(join(stage, 'releases', active, 'manifest.json')), origin);
  write(join(stage, 'releases/index.json'), jsonBytes(catalogue));
  write(join(stage, 'releases/aliases.json'), jsonBytes({ 'at-public': active }));
  write(join(stage, '_redirects'), zipRedirects(ids, githubRepo));
  mkdirSync(join(stage, dirname(legalPage)));
  write(join(stage, legalPage), renderLegal(legal));
}

function copyVoices(stage, id, source) {
  const target = join(stage, 'voice-packs', id);
  requireCondition(lstatSync(source).isDirectory(), 'The voice pack must be a regular directory.');
  const bytes = readRegular(source, 'index.json');
  const index = JSON.parse(bytes);
  requireCondition(
    index.releaseId === id && index.formatVersion === 1,
    'Voice pack edition mismatch.',
  );
  const clips = Object.entries(index.clips);
  requireCondition(clips.length > 0, 'The selected voice pack has no indexed clips.');
  for (const [key, clip] of clips) {
    requireCondition(
      /^[a-f0-9]{64}$/.test(key) && clip.file === `clips/${key}.opus`,
      `Unexpected voice clip name: ${key}`,
    );
    const audio = readRegular(source, clip.file);
    requireCondition(
      audio.length === clip.bytes && audio.subarray(0, 4).toString() === 'OggS',
      `Invalid Opus clip: ${clip.file}`,
    );
    write(join(target, clip.file), audio);
  }
  for (const path of ['LICENSE-ASSETS', 'LICENSES/CC0-1.0.txt', 'LICENSES/CC-BY-4.0.txt'])
    write(join(target, path), readRegular(root, path));
  write(join(target, 'index.json'), bytes);
}

function scan(stage, allowOversize) {
  const paths = [...files(stage)];
  execFileSync(join(root, 'scripts/private-scan.sh'), ['--site', stage], { stdio: 'inherit' });
  const oversized = paths.flatMap((path) => {
    const { size } = lstatSync(join(stage, path));
    return size > 25 * 1024 * 1024 ? [`${path} (${size} bytes)`] : [];
  });
  if (oversized.length) {
    const message =
      `Cloudflare Pages 25 MiB per-file limit exceeded by: ${oversized.join(', ')}. ` +
      'Host oversized static files on Cloudflare R2 and route the same URLs there. ' +
      'ODbL ZIPs go to GitHub Releases. Use --allow-oversize for a build with separate routing or another host.';
    requireCondition(allowOversize, message);
    console.warn(message);
  }
  const fixture = /(?:fixture(?:-at)?|mock)-\d+\.\d+/i;
  const localPath =
    /file:\/\/\/[a-z\d._~-]|\/(?:home|users|(?:private\/)?tmp|(?:private\/)?var\/folders|var\/tmp|root|workspace|mnt\/[a-z])\/[^/\s"'\x00]|\b[a-z]:[\\/]+(?:users|temp)\b/i;
  const sourceMap = /sourceMappingURL\s*=/i;
  let size = 0;
  for (const path of paths) {
    requireCondition(
      !fixture.test(path) && !/\.map(?:\.(?:gz|br))?$/i.test(path),
      `Unexpected path: ${path}`,
    );
    const bytes = readFileSync(join(stage, path));
    size += bytes.length;
    const content = bytes.toString('latin1').replaceAll('\\/', '/');
    requireCondition(!sourceMap.test(content), `Source map directive in ${path}`);
    requireCondition(!fixture.test(content), `Fixture edition ID in ${path}`);
    requireCondition(!localPath.test(content), `Local path in ${path}`);
    if (path.endsWith('.json') && /"audience"\s*:/.test(content)) {
      requireCondition(json(join(stage, path)).audience !== 'local', `Local manifest in ${path}`);
    }
    if (path.endsWith('.js')) {
      requireCondition(!/\b(?:__atlas|setBenchmarkView)\b/.test(content), `Diagnostics in ${path}`);
    }
  }
  console.log(`PASS artifact scan: ${paths.length} Pages files, ${size} bytes`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, stage, ...args] = process.argv.slice(2);
  try {
    if (action === 'assemble') {
      const [id, previous, githubRepo, voices, advisors, origin, ...options] = args;
      const { values } = parseArgs({
        args: options,
        options: {
          ...legalOptions,
          launched: { type: 'string', multiple: true, default: [] },
          retire: { type: 'string', multiple: true, default: [] },
        },
      });
      assemble(
        resolve(stage),
        id,
        previous,
        githubRepo,
        voices === 'true',
        advisors,
        origin,
        values.launched,
        values.retire,
        legalDetails(origin, values),
      );
    } else if (action === 'scan') {
      scan(resolve(stage), args[0] === 'true');
    } else {
      throw new Error('Run assembly through scripts/build-site.sh.');
    }
  } catch (error) {
    console.error(`Public site: ${error.message}`);
    process.exitCode = 1;
  }
}
