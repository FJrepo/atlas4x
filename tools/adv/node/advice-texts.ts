// Prints the final advisor texts (de + en) for Austria and the nine Bundesländer as JSON, computed by the web app's
// own code (release loader, advisor ranking, text templates, clip keys). Run through tools/adv/voices.sh, which
// bundles this file with esbuild and serves `/releases/…` from data/releases/.
//
//   node advice-texts.mjs <releases-dir> <release-id-or-alias>
import { readFile } from 'node:fs/promises';
import { join, normalize } from 'node:path';
import { ADVISOR_METRICS, advisorBrief, adviceText, speakerOf, type AdvisorScope } from '../../../web/src/app/advisors/advice';
import { loadDictionary } from '../../../web/src/app/core/i18n/dictionaries';
import { voiceKey } from '../../../web/src/app/advisors/voice';
import { municipalityTable } from '../../../web/src/app/city/municipalities';
import { countryLabel, type Language } from '../../../web/src/app/core/i18n/i18n';
import { ReleaseLoader } from '../../../web/src/app/core/release/release-loader';

const [releases, requested] = process.argv.slice(2);
if (!releases || !requested) {
  console.error('usage: advice-texts.mjs <releases-dir> <release-id-or-alias>');
  process.exit(2);
}

// The loader fetches `/releases/<id>/<path>`; answer from the local release directory.
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const path = decodeURIComponent(new URL(url, 'http://local').pathname);
  if (!path.startsWith('/releases/')) return new Response(null, { status: 404 });
  const file = normalize(join(releases, path.slice('/releases/'.length)));
  if (!file.startsWith(normalize(releases))) return new Response(null, { status: 404 });
  try {
    const type = file.endsWith('.json') ? 'application/json' : 'application/octet-stream';
    return new Response(await readFile(file), { headers: { 'content-type': type } });
  } catch {
    return new Response(null, { status: 404 });
  }
}) as typeof fetch;

const release = await new ReleaseLoader().load(requested);
const table = await municipalityTable(release, ADVISOR_METRICS);
const states = release.units
  .filter(({ iso, level }) => iso === 'AT' && level === 'state')
  .map(({ id, name }) => ({ kind: 'state' as const, id, name }));

const items = [];
for (const language of ['de', 'en'] as Language[]) {
  await loadDictionary(language);
  const country = countryLabel('AT', language);
  const scopes: AdvisorScope[] = [{ kind: 'country', name: country }, ...states];
  for (const scope of scopes) {
    for (const brief of advisorBrief(table, release.units, scope, country, language)) {
      for (const advice of brief.statements) {
        const advisor = speakerOf(brief.role, advice.id);
        const text = adviceText(advice, language);
        items.push({
          key: await voiceKey(language, advisor, text),
          language,
          advisor,
          scope: scope.kind === 'country' ? 'AT' : scope.id,
          scopeName: scope.name,
          metric: advice.id,
          text,
        });
      }
    }
  }
}
process.stdout.write(JSON.stringify({ releaseId: release.manifest.releaseId, items }, null, 1) + '\n');
