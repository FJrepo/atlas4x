import { countryLabel, messageText, type Language } from '../i18n/i18n';
import type { Label, Manifest, Metric } from './release';

import { METRIC_GROUPS, metricGroup, type MetricGroup } from './metric-groups';

interface VintageRow {
  id: string;
  label: Label;
  period: string;
  summary: string;
  date: number;
}

interface VintageGroup {
  id: MetricGroup;
  summary: string;
  rows: VintageRow[];
}

const YEARS = /\b(1[89]\d\d|2\d\d\d)(?:-(\d{2})(?:-(\d{2}))?)?\b/g;

export function formatPeriod(metric: Metric, language: Language): string | undefined {
  if (!metric.referencePeriodByArea) return metric.referencePeriod?.trim();
  const dates = new Intl.DateTimeFormat(language === 'de' ? 'de-AT' : 'en-GB', {
    day: 'numeric',
    month: language === 'de' ? 'numeric' : 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return formatAreaPeriods(metric.referencePeriodByArea, language, dates);
}

function formatAreaPeriods(
  areas: NonNullable<Metric['referencePeriodByArea']>,
  language: Language,
  dates: Intl.DateTimeFormat,
): string {
  const full: string[] = [];
  const neighbours = new Set<string>();
  for (const area of areas) {
    const date = dates.format(new Date(area.date));
    if (area.scope === 'full') full.push(`${countryLabel(area.iso, language)}: ${date}`);
    else neighbours.add(date);
  }
  const neighbourLabel = messageText('dataVintageNeighbours', language);
  return [...full, ...[...neighbours].map((date) => `${neighbourLabel}: ${date}`)].join(' · ');
}

/** The edition suffix is a sequence in the facts registry. */
export function editionSequence(facts: string, language: Language): string | undefined {
  const [, year, sequence] = /-(\d{4})\.(\d+)(?:\.r\d+)?$/.exec(facts) ?? [];
  return sequence ? `${messageText('edition', language)} ${sequence} (${year})` : undefined;
}

export function editionName(
  { title, facts }: Pick<Manifest, 'title' | 'facts'>,
  language: Language,
) {
  const edition = editionSequence(facts, language);
  return edition ? `${title[language]} · ${edition}` : title[language];
}

const VINTAGE_TOPICS = new Map<string, MetricGroup>([
  ['ghsl.pop', 'populationSettlement'],
  ['yield.food', 'terrainLandCover'],
  ['yield.production', 'economyWork'],
  ['yield.gold', 'economyWork'],
  ['yield.science', 'education'],
  ['yield.culture', 'heritageTourism'],
  ['yield.tourism', 'heritageTourism'],
]);

function newestDate(period: string) {
  let newest = 0;
  for (const [, year, month = '00', day = '00'] of period.matchAll(YEARS))
    newest = Math.max(newest, Number(year + month + day));
  return newest;
}

function dateFormats(language: Language) {
  const locale = language === 'de' ? 'de-AT' : 'en-GB';
  const date = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
  return {
    day: date({ day: 'numeric', month: 'long', year: 'numeric' }),
    month: date({ month: 'long', year: 'numeric' }),
    shortMonth: date({ month: 'short' }),
    longMonth: date({ month: 'long' }),
  };
}

function humanPeriod(period: string, language: Language, dates: ReturnType<typeof dateFormats>) {
  return period
    .replace(
      /\b(\d{4})-(05|11)\/(\d{4})-(10|04)\b/g,
      (range, fromYear, fromMonth, toYear, toMonth) => {
        const winter = fromMonth === '11' && toMonth === '04' && +toYear === +fromYear + 1;
        const summer = fromMonth === '05' && toMonth === '10' && fromYear === toYear;
        if (!winter && !summer) return range;
        const month = (value: string) => {
          const date = new Date(`2000-${value}-01`);
          const short = dates.shortMonth.format(date);
          return language === 'de' && short !== dates.longMonth.format(date) && !short.endsWith('.')
            ? short + '.'
            : short;
        };
        const season = messageText(winter ? 'vintageWinter' : 'vintageSummer', language);
        const year = winter ? `${fromYear}/${toYear.slice(-2)}` : fromYear;
        return `${season} ${year} (${month(fromMonth)}–${month(toMonth)})`;
      },
    )
    .replace(/\b\d{4}-\d{2}(?:-\d{2})?\b/g, (value) => {
      const full = value.length === 10;
      const date = new Date(full ? value : value + '-01');
      return isNaN(date.getTime()) ? value : (full ? dates.day : dates.month).format(date);
    })
    .replace(/\b(\d{4});\s*Wikidata snapshot\b/gi, (_, year) =>
      messageText('vintageWikidataYear', language).replace('{year}', year),
    )
    .replace(/\bWikidata snapshot\b/gi, messageText('vintageWikidata', language))
    .replace(/\bOSM snapshot\b/gi, messageText('vintageOsm', language))
    .replace(/;\s*/g, ' · ');
}

function summaryPeriod(period: string, language: Language, dates: ReturnType<typeof dateFormats>) {
  const recent = period
    .split(/[;,]/)
    .reduce((a, b) => (newestDate(b) > newestDate(a) ? b : a))
    .trim();
  const text = humanPeriod(recent, language, dates);
  return /^\d{4}(?:-\d{2}-\d{2})?$/.test(recent)
    ? messageText('vintageAsOf', language).replace('{period}', text)
    : text;
}

function vintageRow(metric: Metric, language: Language, dates: ReturnType<typeof dateFormats>) {
  const { id, label, referencePeriodByArea: areas } = metric;
  if (areas?.length) {
    const reference = areas.filter(({ scope }) => scope === 'full');
    const newest = (reference.length ? reference : areas)
      .map(({ date }) => date)
      .sort()
      .at(-1)!;
    return {
      id,
      label,
      period: formatAreaPeriods(areas, language, dates.day),
      summary: summaryPeriod(newest, language, dates),
      date: newestDate(newest),
    };
  }

  const period = metric.referencePeriod?.trim();
  if (!period) return null;
  const text = humanPeriod(period, language, dates);
  return {
    id,
    label,
    period: text,
    summary: summaryPeriod(period, language, dates),
    date: newestDate(period),
  };
}

export function dataVintage(metrics: readonly Metric[], language: Language) {
  const dates = dateFormats(language);
  const rowsByTopic = new Map(METRIC_GROUPS.map((topic) => [topic, [] as VintageRow[]]));
  for (const metric of metrics) {
    const row = vintageRow(metric, language, dates);
    if (row) rowsByTopic.get(VINTAGE_TOPICS.get(metric.id) ?? metricGroup(metric.id))!.push(row);
  }
  const groups: VintageGroup[] = [];
  for (const [id, rows] of rowsByTopic) {
    rows.sort((a, b) => b.date - a.date);
    if (rows.length) groups.push({ id, summary: rows[0].summary, rows });
  }
  if (!groups.length) return null;
  const years = groups.flatMap(({ rows }) =>
    rows.flatMap(({ date }) => (date ? [Math.floor(date / 10_000)] : [])),
  );
  return {
    groups,
    from: years.length ? Math.min(...years) : null,
    to: years.length ? Math.max(...years) : null,
  };
}
