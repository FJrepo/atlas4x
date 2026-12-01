import type { ExplorerColumn } from '../core/release/explorer-data';
import type { I18n } from '../core/i18n/i18n';
import type { Credit, Label, Metric } from '../core/release/release';
import { formatPeriod } from '../core/release/vintage';

const STATISTICS_AUSTRIA = { de: 'Statistik Austria', en: 'Statistics Austria' };
const ENVIRONMENT_AGENCY = { de: 'Umweltbundesamt', en: 'Environment Agency Austria' };
const PUBLISHERS: Readonly<Partial<Record<string, Label>>> = {
  'ams-unemployment': {
    de: 'Arbeitsmarktservice Österreich',
    en: 'Public Employment Service Austria',
  },
  'at-national-parks': ENVIRONMENT_AGENCY,
  'at-natura-2000': ENVIRONMENT_AGENCY,
  'bda-monuments-2026': { de: 'Bundesdenkmalamt', en: 'Federal Monuments Authority' },
  'bev-boundaries': {
    de: 'Bundesamt für Eich- und Vermessungswesen',
    en: 'Federal Office of Metrology and Surveying',
  },
  'copernicus-dem-glo30': { de: 'Copernicus', en: 'Copernicus' },
  'eurostat-gdp-nuts3': { de: 'Eurostat', en: 'Eurostat' },
  'geosphere-spartacus-normals': { de: 'GeoSphere Austria', en: 'GeoSphere Austria' },
  ghsl: { de: 'Europäische Kommission (JRC)', en: 'European Commission (JRC)' },
  'gisco-countries': { de: 'Eurostat (GISCO)', en: 'Eurostat (GISCO)' },
  osm: { de: 'OpenStreetMap', en: 'OpenStreetMap' },
  swissboundaries3d: { de: 'swisstopo', en: 'swisstopo' },
  'wikidata-heritage-at': { de: 'Wikidata', en: 'Wikidata' },
  wikidata: { de: 'Wikidata', en: 'Wikidata' },
};

// The v1 release has one title and licence per source. Recognize German titles
// and language-neutral names already published by the registry.
const GERMAN_TITLES = [
  /^Arbeitslose und Schulungsteilnehmer/u,
  /^BEV Verwaltungsgrenzen/u,
  /^Bevölkerung zu Jahresbeginn/u,
  /^Gemeindeverzeichnis/u,
  /^Denkmalliste/u,
  /^Naturschutzgebiete Österreich/u,
];
const NEUTRAL_TITLES = [/^GHSL GHS-/u, /^GISCO Countries \d{4}$/u, /^swissBOUNDARIES3D$/u];

interface Dataset {
  credit: Credit;
  periods: { period: string; indicators: string[] }[];
}

type Lineage = Pick<ExplorerColumn, 'id' | 'sources'> & { label?: Label };

/** Reference periods describe the published city indicators that use a dataset. */
export function citySourceGroups(
  i18n: I18n,
  credits: readonly Credit[],
  lineage: readonly Lineage[],
  metrics: ReadonlyMap<string, Metric>,
  iso?: string,
) {
  const language = i18n.language();
  const german = language === 'de';
  const dates = new Intl.DateTimeFormat(german ? 'de-AT' : 'en-GB', {
    day: 'numeric',
    month: german ? 'numeric' : 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const periodsBySource = new Map<string, Map<string, Set<string>>>();
  for (const { id, sources, label } of lineage) {
    const metric = metrics.get(id);
    const localPeriod = metric?.referencePeriodByArea?.filter(
      (area) => area.scope === 'full' && area.iso === iso,
    );
    const period =
      metric &&
      formatPeriod(
        localPeriod?.length ? { ...metric, referencePeriodByArea: localPeriod } : metric,
        language,
      );
    const indicator = label ?? metric?.label;
    const periods =
      period
        ?.split(/\s*;\s*/u)
        .filter(Boolean)
        .map((entry) => {
          if (!/^\d{4}-\d{2}-\d{2}$/u.test(entry)) return entry;
          const date = new Date(entry);
          return Number.isFinite(date.getTime()) ? dates.format(date) : entry;
        }) ?? [];
    for (const source of sources) {
      const byPeriod = periodsBySource.get(source) ?? new Map<string, Set<string>>();
      periodsBySource.set(source, byPeriod);
      if (!indicator) continue;
      for (const entry of periods) {
        const indicators = byPeriod.get(entry) ?? new Set<string>();
        indicators.add(i18n.label(indicator));
        byPeriod.set(entry, indicators);
      }
    }
  }

  const groups = new Map<string, Dataset[]>();
  for (const credit of credits) {
    const periods = periodsBySource.get(credit.source);
    if (!periods) continue;
    const label = credit.source.startsWith('statat-')
      ? STATISTICS_AUSTRIA
      : PUBLISHERS[credit.source];
    const publisher = label ? i18n.label(label) : i18n.text('cityOtherDatasets');
    const datasets = groups.get(publisher) ?? [];
    datasets.push({
      credit,
      periods: [...periods].map(([period, indicators]) => ({
        period,
        indicators: [...indicators],
      })),
    });
    groups.set(publisher, datasets);
  }

  const lead = i18n.label(STATISTICS_AUSTRIA);
  const other = i18n.text('cityOtherDatasets');
  const order = (name: string) => (name === lead ? 0 : name === other ? 2 : 1);
  return [...groups]
    .sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b, i18n.language()))
    .map(([publisher, datasets]) => ({
      publisher,
      datasets,
      originalTitles: datasets.some(({ credit: { name } }) => {
        if (NEUTRAL_TITLES.some((pattern) => pattern.test(name))) return false;
        return GERMAN_TITLES.some((pattern) => pattern.test(name)) !== german;
      }),
    }));
}
