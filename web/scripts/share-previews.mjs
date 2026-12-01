import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const variants = {
  de: {
    locale: 'de_AT',
    city: 'ort/wien-90001',
    wheel: 'ansicht/riesenrad',
    population: 'ansicht/bevoelkerung',
  },
  en: {
    locale: 'en_GB',
    city: 'place/vienna-90001',
    wheel: 'view/riesenrad',
    population: 'view/population',
  },
};
const publicEdition = /^at-\d+\.\d+\+rules-\d+\.\d+\.\d+(?:\.r(?:[2-9]|[1-9]\d+))?-public$/;
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export const cardSize = { width: 1200, height: 630 };

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => entities[character]);
}

export function publicOrigin(value) {
  if (!/^https:\/\/[a-z\d.-]+\/?$/i.test(value ?? '')) {
    throw new Error(
      'Set --public-origin (or ATLAS_PUBLIC_ORIGIN) to an HTTPS origin, e.g. https://atlas4x.example.',
    );
  }
  return new URL(value).origin;
}

export function editionKeys(editions, keyFor = (id) => id.replace('+', '-')) {
  const entries = new Map();
  for (const id of editions) {
    if (typeof id !== 'string' || !publicEdition.test(id)) {
      throw new Error(`Invalid public share edition: ${id}`);
    }
    const key = keyFor(id);
    if (!/^[a-z\d][a-z\d.-]*$/.test(key) || entries.has(key)) {
      throw new Error(`Unsafe or colliding share edition key: ${key}`);
    }
    entries.set(key, id);
  }
  return Object.fromEntries(entries);
}

export function previewEntries(editions) {
  return Object.entries(editions).flatMap(([edition, releaseId]) =>
    Object.entries(variants).flatMap(([language, { locale, ...slugs }]) =>
      Object.entries(slugs).map(([target, slug]) => ({
        edition,
        releaseId,
        language,
        locale,
        target,
        path: `/s/${edition}/${language}/${slug}/`,
      })),
    ),
  );
}

function withLegalFooter(html, language) {
  const label = language === 'de' ? 'Impressum &amp; Datenschutz' : 'Imprint &amp; privacy';
  const footer = `<footer><p><a href="/legal/#${language}">${label}</a></p></footer>`;
  if (html.includes(footer)) return html;
  if (!html.includes('</main>')) throw new Error('Missing main element in share page.');
  return html.replace('</main>', footer + '\n</main>');
}

export function previewHtml(origin, entry, card) {
  const { language, locale, path, releaseId } = entry;
  const { title, description, alt, parameters, credits } = card;
  const url = new URL(path, origin).href;
  const image = new URL('card.png', url).href;
  const app = new URLSearchParams({ release: releaseId, lang: language, ...parameters });
  const e = escapeHtml;
  const sourceLink = (url, label) => {
    if (!url) return e(label);
    if (!['https:', 'http:'].includes(new URL(url).protocol)) throw new Error('Invalid credit URL');
    return `<a href="${e(url)}">${e(label)}</a>`;
  };
  const de = language === 'de';
  const metadata = {
    'og:type': 'website',
    'og:site_name': 'Atlas4X',
    'og:locale': locale,
    'og:url': url,
    'og:title': title,
    'og:description': description,
    'og:image': image,
    'og:image:type': 'image/png',
    'og:image:width': cardSize.width,
    'og:image:height': cardSize.height,
    'og:image:alt': alt,
    'twitter:card': 'summary_large_image',
    'twitter:title': title,
    'twitter:description': description,
    'twitter:image': image,
    'twitter:image:alt': alt,
  };
  return withLegalFooter(
    `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(title)}</title>
<meta name="description" content="${e(description)}">
<link rel="canonical" href="${e(url)}">
${Object.entries(metadata)
  .map(
    ([name, content]) =>
      `<meta ${name.startsWith('og:') ? 'property' : 'name'}="${name}" content="${e(content)}">`,
  )
  .join('\n')}
<style>
:root{color-scheme:dark;background:#0b1424;color:#f7f8f2;font:1rem/1.5 system-ui,sans-serif}
main{max-width:48rem;margin:2rem auto;padding:0 1rem} img{display:block;width:100%;height:auto;border-radius:.75rem}
a{color:#0b1424;background:#f6cf55;display:inline-flex;align-items:center;min-height:44px;padding:0 1rem;border-radius:.4rem;font-weight:700}
summary{cursor:pointer} li{overflow-wrap:anywhere}
</style>
</head>
<body>
<main>
<img src="card.png" width="${cardSize.width}" height="${cardSize.height}" alt="${e(alt)}">
<h1>${e(title)}</h1>
<p>${e(description)}</p>
<p><a href="/?${e(app)}">${de ? 'Karte öffnen' : 'Open map'}</a></p>
<p>${card.edition ? `${de ? 'Ausgabe' : 'Edition'} ${e(card.edition[1])} (${e(card.edition[0])})<br>` : ''}<small>${e(releaseId)}</small></p>
<details><summary>${de ? 'Quellen und Lizenzen' : 'Sources and licences'}</summary><ul>
${credits
  .map(
    ({ name, url, attribution, licence, licenceUrl, notices, changes }) =>
      '<li>' +
      [
        sourceLink(url, name),
        e(attribution),
        sourceLink(licenceUrl, licence),
        ...(notices ?? []).map(e),
        changes && e(changes),
      ]
        .filter(Boolean)
        .join(' · ') +
      '</li>',
  )
  .join('\n')}
<li>Wabengipfel by Atlas4X contributors, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a></li>
</ul></details>
</main>
</body>
</html>
`,
    language,
  );
}

const json = (path) => JSON.parse(readFileSync(path, 'utf8'));

export async function buildPreviews(stage, active, previous, origin) {
  const { readRegular } = await import('./assemble-site.mjs');
  const editions = editionKeys(json(join(stage, 'releases/index.json')).map(({ id }) => id));
  const oldIndex = previous && join(previous, 's/index.json');
  const old =
    oldIndex && existsSync(oldIndex) ? JSON.parse(readRegular(previous, 's/index.json')) : null;
  const retained = new Set(
    Object.keys(editions).filter((key) => Object.hasOwn(old?.editions ?? {}, key)),
  );
  for (const key of retained) {
    if (old.editions[key] !== editions[key])
      throw new Error(`Retained share edition key collision: ${key}`);
  }
  if (retained.size && old.origin !== origin) {
    throw new Error('The public origin differs from the origin of retained share previews.');
  }
  const selected = Object.fromEntries(
    Object.entries(editions).filter(([key, id]) => id === active || retained.has(key)),
  );
  const manifestHashes = Object.fromEntries(
    Object.entries(selected).map(([key, id]) => {
      const manifest = readRegular(stage, `releases/${id}/manifest.json`);
      const digest = createHash('sha256').update(manifest).digest('hex');
      if (retained.has(key) && old.manifestHashes?.[key] !== digest) {
        throw new Error(
          `The verified manifest differs from the edition used by retained cards for ${id}.`,
        );
      }
      return [key, digest];
    }),
  );
  const entries = previewEntries(selected);
  const { renderCards } = await import('./share-preview-cards.mjs');
  const cards = await renderCards(
    stage,
    entries.filter(({ edition }) => !retained.has(edition) || !old.linkedCredits),
  );
  const indexEntries = [];
  let bytes = 0;
  let largest = 0;
  for (const entry of entries) {
    const { path, edition, language, target } = entry;
    const card = cards.get(path);
    const prior = retained.has(edition)
      ? old.entries.find(
          (row) =>
            row.path === path &&
            row.edition === edition &&
            row.language === language &&
            row.target === target,
        )
      : null;
    const value = prior?.value ?? card?.value;
    if (typeof value !== 'string' || !value) throw new Error(`Missing target for ${path}`);
    indexEntries.push({ edition, language, target, path, value });
    const directory = join(stage, path);
    mkdirSync(directory, { recursive: true });
    for (const [name, data] of [
      ['index.html', card && previewHtml(origin, entry, card)],
      ['card.png', card?.image],
    ]) {
      const keep = retained.has(edition) && (name === 'card.png' || old.linkedCredits);
      let payload = keep ? readRegular(previous, path.slice(1) + name) : data;
      if (keep && name === 'index.html')
        payload = withLegalFooter(payload.toString('utf8'), language);
      const destination = join(directory, name);
      writeFileSync(destination, payload, { flag: 'wx' });
      const { size } = statSync(destination);
      largest = Math.max(largest, size);
      bytes += size;
    }
  }
  const index =
    JSON.stringify({
      origin,
      editions: selected,
      manifestHashes,
      linkedCredits: true,
      entries: indexEntries,
    }) + '\n';
  writeFileSync(join(stage, 's/index.json'), index, { flag: 'wx' });
  console.log(
    `Share previews: ${entries.length} cards, ${bytes + Buffer.byteLength(index)} bytes (largest file ${largest} bytes)`,
  );
}

async function main([command, ...args]) {
  if (command === 'origin') console.log(publicOrigin(args[0]));
  else if (command === 'build') await buildPreviews(...args.slice(0, 3), publicOrigin(args[3]));
  else throw new Error('Run share preview generation through scripts/build-site.sh.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main(process.argv.slice(2)).catch((error) => {
    console.error(`Share previews: ${error.message}`);
    process.exitCode = 1;
  });
}
