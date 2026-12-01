import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import {
  editionKeys,
  buildPreviews,
  escapeHtml,
  previewEntries,
  previewHtml,
  publicOrigin,
} from './share-previews.mjs';

const active = 'at-2026.16+rules-0.4.1-public';
const revision = 'at-2026.16+rules-0.4.1.r2-public';
const origin = 'https://atlas4x.example';

test('indexes full immutable editions and builds only the six reviewed paths per key', () => {
  const index = editionKeys([active, revision]);
  assert.deepEqual(index, {
    'at-2026.16-rules-0.4.1-public': active,
    'at-2026.16-rules-0.4.1.r2-public': revision,
  });
  const entries = previewEntries(index);
  assert.equal(new Set(entries.map(({ path }) => path)).size, 12);
  assert.deepEqual(
    entries
      .filter(({ releaseId }) => releaseId === revision)
      .map(({ path }) => path.split('/').slice(3).join('/')),
    [
      'de/ort/wien-90001/',
      'de/ansicht/riesenrad/',
      'de/ansicht/bevoelkerung/',
      'en/place/vienna-90001/',
      'en/view/riesenrad/',
      'en/view/population/',
    ],
  );
  assert.throws(() => editionKeys([active, revision], () => 'same-key'), /colliding/);
  assert.throws(() => editionKeys([active], () => '../escape'), /Unsafe/);
  assert.throws(() => editionKeys([active.replace('-public', '')]), /Invalid/);
});

test('retains original card bytes and adds the footer to earlier share pages', async (t) => {
  const temporary = mkdtempSync(join(tmpdir(), 'atlas-share-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const previous = join(temporary, 'previous');
  const stage = join(temporary, 'stage');
  const editions = editionKeys([active]);
  const [key] = Object.keys(editions);
  const entries = previewEntries(editions).map((entry) => ({ ...entry, value: entry.target }));
  const manifest = JSON.stringify({ releaseId: active });
  const manifestHashes = { [key]: createHash('sha256').update(manifest).digest('hex') };
  for (const { path } of entries) {
    const directory = join(previous, path);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'index.html'), `<main>${path}</main>`);
    writeFileSync(join(directory, 'card.png'), Buffer.from([1, 2, 3]));
  }
  writeFileSync(
    join(previous, 's/index.json'),
    JSON.stringify({ origin, editions, manifestHashes, linkedCredits: true, entries }),
  );
  mkdirSync(join(stage, 'releases', active), { recursive: true });
  writeFileSync(join(stage, 'releases/index.json'), JSON.stringify([{ id: active }]));
  const manifestPath = join(stage, 'releases', active, 'manifest.json');
  writeFileSync(manifestPath, '{}');

  await assert.rejects(
    buildPreviews(stage, active, previous, 'https://another.example'),
    /origin differs/,
  );
  await assert.rejects(buildPreviews(stage, active, previous, origin), /manifest differs/);
  writeFileSync(manifestPath, manifest);
  await buildPreviews(stage, active, previous, origin);
  assert.deepEqual(
    JSON.parse(readFileSync(join(stage, 's/index.json'), 'utf8')).editions,
    editions,
  );
  for (const { path, language } of entries) {
    assert.deepEqual(
      readFileSync(join(stage, path, 'card.png')),
      readFileSync(join(previous, path, 'card.png')),
    );
    const html = readFileSync(join(stage, path, 'index.html'), 'utf8');
    assert.equal(
      html.replace(/<footer>.*<\/footer>\n/, ''),
      readFileSync(join(previous, path, 'index.html'), 'utf8'),
    );
    assert.ok(html.includes(`href="/legal/#${language}"`));
  }
});

test('accepts a configured HTTPS origin only', () => {
  assert.equal(publicOrigin(origin + '/'), origin);
  for (const invalid of [
    undefined,
    'http://atlas4x.example',
    origin + '/s/',
    origin + '?x=1',
    origin + '/#',
    'https://user@atlas4x.example',
    '//atlas4x.example',
  ]) {
    assert.throws(() => publicOrigin(invalid), /HTTPS origin/);
  }
});

test('escapes text and attributes and percent-encodes immutable IDs in app links', () => {
  const tainted = `Wien & 'Groß' "Nord" <script>alert(1)</script>`;
  assert.equal(escapeHtml('&<>"\''), '&amp;&lt;&gt;&quot;&#39;');
  const [entry] = previewEntries(editionKeys([active]));
  const { window } = new JSDOM(
    previewHtml(origin, entry, {
      edition: ['2026', '16'],
      title: tainted,
      description: tainted,
      alt: tainted,
      credits: [
        {
          name: tainted,
          attribution: tainted,
          url: origin + '/source',
          licence: 'CC BY',
          licenceUrl: origin + '/licence',
        },
      ],
      parameters: { city: 'AT:gem:2026:90001' },
    }),
    { url: origin },
  );
  try {
    const { document } = window;
    assert.equal(document.querySelectorAll('script').length, 0);
    assert.equal(document.title, tainted);
    const id = document.querySelector('p small');
    assert.equal(id.textContent, active);
    assert.equal(id.parentNode.firstChild.textContent, 'Ausgabe 16 (2026)');
    assert.equal(document.querySelector('meta[property="og:description"]').content, tainted);
    assert.equal(document.querySelector('meta[name="twitter:image:alt"]').content, tainted);
    assert.equal(document.querySelector('img').alt, tainted);
    assert.equal(document.querySelector('footer a').textContent, 'Impressum & Datenschutz');
    assert.equal(document.querySelector('footer a').pathname, '/legal/');
    assert.equal(document.querySelector('li a').textContent, tainted);
    assert.deepEqual(
      [...document.querySelectorAll('li:first-child a')].map((a) => a.href),
      [origin + '/source', origin + '/licence'],
    );
    const href = document.querySelector('a').href;
    assert.match(href, /%2Brules-/);
    assert.deepEqual(Object.fromEntries(new URL(href).searchParams), {
      release: active,
      lang: 'de',
      city: 'AT:gem:2026:90001',
    });
  } finally {
    window.close();
  }
});
