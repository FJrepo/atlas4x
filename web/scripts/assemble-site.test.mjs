import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pagesHeaders } from './pages-headers.mjs';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import {
  copyRelease,
  releaseCatalogue,
  editionHints,
  licenceHeaders,
  zipRedirects,
} from './assemble-site.mjs';
import { legalDetails, renderLegal } from './legal.mjs';

const preview = 'at-2026.15+rules-0.4.0-public';
const first = 'at-2026.16+rules-0.4.0.r2-public';
const next = 'at-2026.17+rules-0.4.0-public';
const entries = (...ids) => ids.map((id) => ({ id, title: { de: id, en: id } }));

test('rollover requires an explicit decision for every previous edition', () => {
  assert.throws(
    () => releaseCatalogue(entries(first), entries(preview), first, []),
    /requires --launched or --retire/,
  );
  assert.throws(
    () => releaseCatalogue(entries(first), entries(first), first, [], [first]),
    /Invalid retirement/,
  );
  assert.deepEqual(
    releaseCatalogue(entries(next), entries(preview, first), next, [first], [preview]),
    entries(next, first),
  );
});

test('retaining a site edition whose manifest was rewritten names the prior publisher', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-site-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const previous = join(dir, 'prior');
  const installed = join(dir, 'installed');
  for (const releases of [join(previous, 'releases'), installed]) {
    const folder = join(releases, preview);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, 'manifest.json'),
      JSON.stringify({ releaseId: preview, files: { 'relief/index.json': releases } }),
    );
  }
  assert.throws(
    () => copyRelease(join(dir, 'stage'), preview, previous, installed),
    /Cannot retain .*previous publisher rewrote/,
  );
});

test('release copying keeps the disclosure outside the ZIP input tree', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-legal-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stage = join(dir, 'site');
  const releases = join(dir, 'installed');
  const edition = join(releases, first);
  mkdirSync(join(stage, 'legal'), { recursive: true });
  mkdirSync(edition, { recursive: true });
  writeFileSync(join(stage, 'legal/index.html'), 'Synthetic disclosure');
  writeFileSync(
    join(edition, 'manifest.json'),
    JSON.stringify({ releaseId: first, world: 'at', audience: 'public', files: {} }),
  );
  copyRelease(stage, first, '', releases);
  assert.ok(existsSync(join(stage, 'releases', first, 'manifest.json')));
  assert.ok(!existsSync(join(stage, 'releases', first, 'legal/index.html')));

  mkdirSync(join(edition, 'legal'));
  writeFileSync(join(edition, 'legal/index.html'), 'Synthetic disclosure');
  assert.throws(() => copyRelease(stage, first, '', releases), /Unlisted file.*legal\/index.html/);
});

test('release copying requires both an allowed extension and matching content', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-release-payload-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const releases = join(dir, 'installed');
  const edition = join(releases, first);
  const webp = Buffer.from(
    'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v02aAA=',
    'base64',
  );
  const html = '<!doctype html><title>Fixture</title>';
  const fixtures = [
    ['data.json', '{"tiles":[]}'],
    ['tile.webp', webp],
    ['page.html', html, false],
    ['module.js', '[]', false],
    ['image.svg', '<svg/>', false],
    ['data.json', html, false],
    ['data.json', Buffer.from([0x22, 0xff, 0x22]), false],
    ['tile.webp', html, false],
    ['tile.webp', webp.subarray(0, 20), false],
  ];
  for (const [index, [path, content, allowed = true]] of fixtures.entries()) {
    rmSync(edition, { recursive: true, force: true });
    mkdirSync(edition, { recursive: true });
    writeFileSync(join(edition, path), content);
    writeFileSync(
      join(edition, 'manifest.json'),
      JSON.stringify({
        releaseId: first,
        world: 'at',
        audience: 'public',
        files: { [path]: 'sha256:' + createHash('sha256').update(content).digest('hex') },
        sizes: { [path]: Buffer.byteLength(content) },
      }),
    );
    const stage = join(dir, `stage-${index}`);
    const copy = () => copyRelease(stage, first, '', releases);
    if (allowed) {
      copy();
      assert.ok(existsSync(join(stage, 'releases', first, path)));
    } else {
      assert.throws(copy, /Unsupported release payload/);
      assert.ok(!existsSync(join(stage, 'releases', first, path)));
    }
  }
});

test('hints follow the live alias and matching public manifest before requesting edition files', async () => {
  const manifest = {
    releaseId: first,
    audience: 'public',
    files: { 'tiles/index.json': 'digest' },
  };
  const body = JSON.stringify(manifest);
  const digest = createHash('sha256').update(body).digest('hex');
  const hints = editionHints(manifest, { en: 'en.js', de: 'de.js' }, ['art.js'], digest);
  const base = '/releases/' + encodeURIComponent(first) + '/';
  async function visit(query, alias, manifestBody = body) {
    const requests = [];
    let complete;
    const finished = new Promise((resolve) => {
      complete = resolve;
    });
    const dom = new JSDOM('<head>' + hints + '</head>', {
      url: 'https://atlas.example/' + query,
      runScripts: 'dangerously',
      beforeParse(window) {
        window.localStorage.setItem('atlas4x.language', 'de');
        Object.defineProperty(window, 'crypto', {
          value: {
            subtle: {
              async digest(...args) {
                const result = await webcrypto.subtle.digest(...args);
                setImmediate(complete);
                return result;
              },
            },
          },
        });
        window.fetch = async (path) => {
          requests.push(path);
          return new Response(
            path === '/releases/aliases.json'
              ? JSON.stringify({ 'at-public': alias })
              : manifestBody,
          );
        };
      },
    });
    try {
      if (alias === first && !query.includes(next)) await finished;
      else await new Promise((resolve) => setImmediate(resolve));
      return {
        requests,
        links: [...dom.window.document.querySelectorAll('link')].map(
          (link) => new URL(link.href).pathname,
        ),
      };
    } finally {
      dom.window.close();
    }
  }
  assert.deepEqual(await visit('?release=' + next + '&view=1,2,110', first), {
    requests: [],
    links: ['/de.js', '/art.js'],
  });
  assert.deepEqual(await visit('?lang=en', next), {
    requests: ['/releases/aliases.json'],
    links: ['/en.js'],
  });
  const requests = ['/releases/aliases.json', base + 'manifest.json'];
  assert.deepEqual(await visit('?lang=en', first), {
    requests,
    links: ['/en.js', base + 'tiles/index.json'],
  });
  assert.deepEqual(await visit('?release=' + first, first), {
    requests: [base + 'manifest.json'],
    links: ['/de.js', base + 'tiles/index.json'],
  });
  assert.deepEqual(
    await visit('?lang=en', first, JSON.stringify({ ...manifest, audience: 'local' })),
    { requests, links: ['/en.js'] },
  );
});

test('edition cache rules cover nested files and exclude the two mutable catalogues', () => {
  const [rule] = pagesHeaders('/releases/:edition/*\n  Cache-Control: immutable\n');
  for (const id of [first, encodeURIComponent(first), next]) {
    assert.ok(rule.pattern.test('/releases/' + id + '/view/places.json'));
  }
  for (const file of ['aliases.json', 'index.json'])
    assert.ok(!rule.pattern.test('/releases/' + file));
});

test('ZIP redirects match the literal edition ID that the app links', () => {
  const encoded = encodeURIComponent(first);
  const target = `https://github.com/example/atlas/releases/download/${encoded}/atlas4x-odbl.zip 302`;
  assert.equal(zipRedirects([first], 'example/atlas'), `/releases/${first}.zip ${target}\n`);
});

test('Pages serves software, asset and voice licences as text', () => {
  const rules = pagesHeaders(licenceHeaders(['NOTICE', 'CC0-1.0.txt']));
  const type = (path) => rules.find((rule) => rule.pattern.test(path))?.values['Content-Type'];
  for (const path of [
    '/LICENSE',
    '/LICENSE-ASSETS',
    '/LICENSES/NOTICE',
    `/voice-packs/${first}/LICENSE-ASSETS`,
    `/voice-packs/${encodeURIComponent(first)}/LICENSE-ASSETS`,
  ]) {
    assert.equal(type(path), 'text/plain; charset=utf-8');
  }
  assert.equal(type('/THIRD-PARTY-NOTICES.md'), 'text/markdown; charset=utf-8');
  assert.equal(type('/LICENSES/CC0-1.0.txt'), undefined);
  assert.equal(type('/voice-packs/one/two/LICENSE-ASSETS'), undefined);
});

test('site scan warns when no denylist is set and accepts the explicit opt-out silently', (t) => {
  const site = mkdtempSync(join(tmpdir(), 'atlas-scan-option-'));
  t.after(() => rmSync(site, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.ATLAS_PRIVATE_DENYLIST;
  const scan = () =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./assemble-site.mjs', import.meta.url)), 'scan', site],
      {
        encoding: 'utf8',
        env,
      },
    );
  const unset = scan();
  assert.equal(unset.status, 0);
  assert.match(unset.stderr, /WARNING: Private scan skipped.*ATLAS_PRIVATE_DENYLIST/);
  env.ATLAS_PRIVATE_DENYLIST = 'none';
  const optedOut = scan();
  assert.equal(optedOut.status, 0);
  assert.equal(optedOut.stderr, '');
});

test('the site scan rejects a literal private term without logging its value', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-private-scan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const site = join(dir, 'site');
  mkdirSync(join(site, 'legal'), { recursive: true });
  const denylist = join(dir, 'denylist');
  const term = 'Synthetic.[private]';
  writeFileSync(denylist, '\n' + term + '\n');
  const scan = () =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./assemble-site.mjs', import.meta.url)), 'scan', site],
      {
        encoding: 'utf8',
        env: { ...process.env, ATLAS_PRIVATE_DENYLIST: denylist },
      },
    );
  writeFileSync(join(site, 'legal/index.html'), term);
  assert.equal(scan().status, 0);
  for (const nearMiss of [
    'index.html',
    'legal/other.html',
    'nested/legal/index.html',
    'releases/edition/legal/index.html',
  ]) {
    const path = join(site, nearMiss);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, term.toLowerCase());
    const rejected = scan();
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /Private denylist match/);
    assert.ok(!rejected.stderr.toLowerCase().includes(term.toLowerCase()));
    rmSync(path);
  }
  const normalScan = fileURLToPath(new URL('../../scripts/private-scan.sh', import.meta.url));
  assert.equal(
    spawnSync(normalScan, [site], { env: { ...process.env, ATLAS_PRIVATE_DENYLIST: denylist } })
      .status,
    1,
  );
});

const exampleOrigin = 'https://atlas4x.example';
const fakeLegal = {
  operator: 'Erika Musterfrau',
  place: 'Musterstadt',
  contact: 'kontakt@example.org',
  purpose: { de: 'Fiktiver Kartenatlas', en: 'Fictional map atlas' },
};

test('validates the private file and never includes its contents in errors', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-legal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legal = join(dir, 'legal.json');
  const repoFile = fileURLToPath(new URL('../package.json', import.meta.url));
  const link = join(dir, 'repo-link.json');
  symlinkSync(repoFile, link);
  for (const file of ['', dir, legal, repoFile, link]) {
    assert.throws(() => legalDetails(exampleOrigin, { legal: file }), /readable JSON file outside/);
  }
  writeFileSync(legal, 'broken JSON ' + fakeLegal.operator);
  assert.throws(() => legalDetails(exampleOrigin, { legal }), {
    message: '--legal file must contain valid JSON.',
  });
  for (const invalid of [
    { operator: undefined },
    { place: '   ' },
    { contact: [] },
    { purpose: {} },
    { purpose: { de: 'Fiktiver Kartenatlas', en: 'FILL IN' } },
  ]) {
    writeFileSync(legal, JSON.stringify({ ...fakeLegal, ...invalid }));
    assert.throws(() => legalDetails(exampleOrigin, { legal }), /nonempty string/);
  }
});

test('renders escaped values for both languages and a dated bilingual preview without details', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-legal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legal = join(dir, 'legal.json');
  const extra = ' & "Nord" \'Test\' <img src=bad> {{contact}}';
  writeFileSync(legal, JSON.stringify({ ...fakeLegal, operator: fakeLegal.operator + extra }));
  const date = new Date('2026-11-30T23:30:00Z');
  const configured = new JSDOM(renderLegal(legalDetails(exampleOrigin, { legal }), date));
  const preview = new JSDOM(renderLegal(legalDetails(exampleOrigin, {}), date));
  t.after(() => {
    configured.window.close();
    preview.window.close();
  });
  const { document } = configured.window;
  assert.equal(document.querySelector('img, script'), null);
  for (const language of ['de', 'en']) {
    const section = document.getElementById(language);
    assert.ok(section.querySelector('.notice').hidden);
    assert.ok(!section.querySelector('dl').hidden);
    assert.deepEqual(
      [...section.querySelectorAll('dd')].map((dd) => dd.textContent),
      [fakeLegal.operator + extra, fakeLegal.place, fakeLegal.contact, fakeLegal.purpose[language]],
    );
    assert.equal(section.querySelector('time').dateTime, '2026-12-01');
  }
  const { document: previewDoc } = preview.window;
  assert.equal(previewDoc.querySelectorAll('.notice:not([hidden])').length, 2);
  assert.equal(previewDoc.querySelectorAll('dl[hidden]').length, 2);
});

test('production requires --legal before assembling any output', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-legal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, 'site');
  const assembler = fileURLToPath(new URL('./assemble-site.mjs', import.meta.url));
  const buildScript = fileURLToPath(new URL('../../scripts/build-site.sh', import.meta.url));
  for (const [origin, flags] of [
    ['https://atlas4x.example.org.invalid', []],
    [exampleOrigin, ['--production']],
  ]) {
    for (const result of [
      spawnSync(
        process.execPath,
        [
          assembler,
          'assemble',
          output,
          first,
          '',
          'Example/atlas4x',
          'false',
          '',
          origin,
          ...flags,
        ],
        { encoding: 'utf8' },
      ),
      spawnSync(
        buildScript,
        ['--github-repo', 'Example/atlas4x', '--public-origin', origin, ...flags],
        { encoding: 'utf8' },
      ),
    ]) {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Production builds require --legal/);
    }
    assert.ok(!existsSync(output));
  }
});
