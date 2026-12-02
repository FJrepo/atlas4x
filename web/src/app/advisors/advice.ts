import { inRegion } from '../core/i18n/region-name';
import { euros, formatValue, percent, withApproximation, type Language } from '../core/format';
import { messageText, unitLabel } from '../core/i18n/i18n';
import { numericValue, type ExplorerTable } from '../core/release/explorer-data';
import type { AdminUnit } from '../core/release/release';
import {
  municipalities,
  POPULATION,
  type Municipality,
  type MunicipalityColumn,
} from '../city/municipalities';
// Voiced sentences live next to the advisor code, so they load with the advisor views rather than the first paint.
import voiced from './advice-text.json';
// The on-screen sentence: the voiced wording without the rank clause, which the rank chip carries instead.
import short from './advice-short.json';

export { inRegion };

const ROLES = [
  { id: 'economy', metrics: ['gdp.total'] },
  { id: 'work', metrics: ['workplace.total', 'unemployment.aest'] },
  { id: 'people', metrics: [POPULATION, 'pop.density'] },
  { id: 'education', metrics: ['education.tertiary', 'education.secondary'] },
  { id: 'environment', metrics: ['protected.nationalpark'] },
  { id: 'heritage', metrics: ['heritage.monuments'] },
  { id: 'tourism', metrics: ['tourism.summer.nights', 'tourism.winter.nights'] },
  { id: 'terrain', metrics: ['elev.mean', 'built.share'] },
  { id: 'climate', metrics: ['climate.sunshine', 'climate.precipitation', 'climate.temperature'] },
] as const;

export const ADVISOR_METRICS = ROLES.flatMap(({ metrics }) => [...metrics]);
export type AdvisorId = (typeof ROLES)[number]['id'];
export type AdvisorRole = AdvisorId | 'defining';
export const ADVISOR_IDS: readonly AdvisorId[] = ROLES.map(({ id }) => id);

/** The persona who speaks a statement: the role's advisor, or for a defining fact the advisor of its metric. */
export function speakerOf(role: AdvisorRole, metric: string): AdvisorId {
  if (role !== 'defining') return role;
  return (
    ROLES.find(({ metrics }) => (metrics as readonly string[]).includes(metric))?.id ?? 'people'
  );
}

export type AdvisorScope =
  { kind: 'country'; name: string } | { kind: 'state' | 'municipality'; id: string; name: string };

interface Observation {
  id: string;
  metric: string;
  place: string;
  municipalityId: string;
  region: string;
  value: string;
  sources: readonly string[];
}

export interface RankAdvice extends Observation {
  rank: number;
  count: number;
  phrasing: number;
  concentration?: string;
}

export interface DefiningAdvice extends Observation {
  reference: string;
  reporting: number;
}

export type Advice = RankAdvice | DefiningAdvice;

export interface AdvisorBrief {
  role: AdvisorRole;
  statements: Advice[];
}

const RANK_MESSAGES = ['advisorRank', 'advisorRankAlternate', 'advisorRankMetricFirst'] as const;

/**
 * The advisor's full sentence, as the voice pack speaks it (clip keys hash this text). Known metrics have their own wording in the advisor's voice (`advice-text.json`:
 * `top_<metric>` for the area's first place, `rank_<metric>` otherwise); other metrics fall back to the generic rank
 * sentences.
 * Every variant states the same facts: place, value, rank, the reporting population and the comparison area.
 */
export function adviceText(advice: Advice, language: Language): string {
  const fields = baseFields(advice, language);
  if ('reference' in advice) {
    fields['metric'] = advice.metric;
    fields['reference'] = advice.reference;
    fields['count'] = advice.reporting.toLocaleString(language);
    return interpolate(messageText('advisorDefiningFact', language), fields);
  }
  fields['rank'] = advice.rank.toLocaleString(language);
  fields['count'] = advice.count.toLocaleString(language);
  const own = voicedText(`${advice.rank === 1 ? 'top' : 'rank'}_${advice.id}`, language);
  const template =
    own && (fields['period'] || !own.includes('{period}'))
      ? own
      : messageText(RANK_MESSAGES[advice.phrasing], language);
  const statement = interpolate(template, fields);
  return advice.concentration === undefined
    ? statement
    : statement +
        ' ' +
        messageText('advisorConcentration', language).replace('{ratio}', advice.concentration);
}

const VOICED: Record<Language, Readonly<Record<string, string>>> = voiced;
const SHORT: Record<Language, Readonly<Record<string, string>>> = short;

/** A run of the on-screen sentence; `strong` marks the key figure. */
export interface AdvicePart {
  text: string;
  strong?: boolean;
}

/** The compact rank (or median) chip next to a statement and the full comparison it stands for. */
export interface AdviceChip {
  /** "Platz 1 / 2.092", "Median aus 2.092". */
  text: string;
  /** "Platz 1 von 2.092": a rank with its denominator written out in the phone dialog. */
  phoneText?: string;
  /** "Platz 1 von 2.092 Gemeinden mit veröffentlichten Werten in Österreich": reporting population and area. */
  fact: string;
}

/**
 * The sentence the advisor card shows. It is the voiced sentence ({@link adviceText}) without the repeated rank,
 * reporting and area clauses: place and value stay in the sentence; rank, reporting count and area move to
 * {@link adviceChip}, and the area is named once above the cards ({@link adviceScope}). The value is marked as the key
 * figure.
 */
export function adviceParts(advice: Advice, language: Language): AdvicePart[] {
  const fields = baseFields(advice, language);
  if ('reference' in advice) {
    fields['reference'] = advice.reference;
    return parts(SHORT[language]['defining'], fields);
  }
  const own = shortText(`${advice.rank === 1 ? 'top' : 'rank'}_${advice.id}`, language);
  const template =
    own && (fields['period'] || !own.includes('{period}'))
      ? own
      : SHORT[language]['generic'].replace('{metric}', advice.metric);
  const sentence = parts(template, fields);
  return advice.concentration === undefined
    ? sentence
    : [
        ...sentence,
        {
          text:
            ' ' +
            messageText('advisorConcentration', language).replace('{ratio}', advice.concentration),
        },
      ];
}

/**
 * The rank chip ("Platz 1 / 2.092"; "Höchster Wert / 2.092" where high is unfavourable) or, for a defining fact, the
 * median chip, each with its full comparison.
 */
export function adviceChip(advice: Advice, language: Language): AdviceChip {
  const fields = baseFields(advice, language);
  if ('reference' in advice) {
    fields['count'] = advice.reporting.toLocaleString(language);
    fields['reference'] = advice.reference;
    return {
      text: interpolate(SHORT[language]['medianChip'], fields),
      fact: interpolate(SHORT[language]['medianFact'], fields),
    };
  }
  fields['rank'] = advice.rank.toLocaleString(language);
  fields['count'] = advice.count.toLocaleString(language);
  let rankKey = 'rank';
  if (HIGH_IS_UNFAVOURABLE.has(advice.id)) {
    // "Platz 1" for the highest unemployment would read like a win: name the order instead.
    fields['ordinal'] = ordinal(advice.rank);
    rankKey = advice.rank === 1 ? 'high' : 'highRank';
  }
  const rank = interpolate(SHORT[language][rankKey + 'Chip'], fields);
  return {
    text: `${rank} / ${fields['count']}`,
    phoneText: `${rank} ${SHORT[language]['rankJoin']} ${fields['count']}`,
    fact: interpolate(SHORT[language][rankKey + 'Fact'], fields),
  };
}

/**
 * Advisor metrics where a high value is unfavourable. Their ranks still run from the highest value down, but the chip
 * says "Höchster Wert" / "Highest" rather than "Platz 1" / "Rank 1". The release metadata has no polarity, so the list
 * is kept here; add a metric when it joins an advisor.
 */
export const HIGH_IS_UNFAVOURABLE: ReadonlySet<string> = new Set(['unemployment.aest']);

/** English ordinals for the "2nd highest" chip: 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st, 1,002nd. */
function ordinal(rank: number): string {
  const tens = rank % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][rank % 10] ?? 'th');
  return rank.toLocaleString('en') + suffix;
}

/** "Ränge unter den Gemeinden in Tirol": the comparison area of a briefing, shown once above the cards. */
export function adviceScope(region: string, language: Language): string {
  return SHORT[language]['scope'].replace('{in}', inRegion(region, language));
}

/** Labels of the advisor bubbles; they live with the advisor texts, so the first-paint bundle does not carry them. */
export type AdviceLabel =
  | 'voiceBadge'
  | 'voicePlay'
  | 'voiceStop'
  | 'more'
  | 'source'
  | 'sourceMethod'
  | 'moreSources'
  | 'advisorTopic'
  | 'advisorFinding'
  | 'advisorHighest'
  | 'advisorValue'
  | 'oneTopic'
  | 'topics'
  | 'oneObservation'
  | 'observations'
  | 'countNote'
  | 'reportingNote'
  | 'medianNote';

export function adviceLabel(key: AdviceLabel, language: Language): string {
  return SHORT[language][key];
}

function shortText(key: string, language: Language): string | undefined {
  return Object.hasOwn(SHORT[language], key) ? SHORT[language][key] : undefined;
}

function baseFields(advice: Advice, language: Language): Record<string, string> {
  return {
    place: advice.place,
    metric: inlineLabel(advice.metric, language),
    // Both German monument sentences start with “Mit”. Keep the register value in the nominative.
    value:
      language === 'de' && advice.id === 'heritage.monuments'
        ? advice.value.replace(/ Denkmäler$/, ' Denkmälern')
        : advice.value,
    region: advice.region,
    in: inRegion(advice.region, language),
    period: period(advice.metric, language),
  };
}

/** Interpolates a template into runs, with the value as its own strong run. */
function parts(template: string, fields: Record<string, string>): AdvicePart[] {
  const runs: AdvicePart[] = [];
  for (const [index, piece] of template.split('{value}').entries()) {
    if (index > 0) runs.push({ text: fields['value'], strong: true });
    if (piece) runs.push({ text: interpolate(piece, fields) });
  }
  return runs;
}

function voicedText(key: string, language: Language): string | undefined {
  return Object.hasOwn(VOICED[language], key) ? VOICED[language][key] : undefined;
}

/** A metric label inside an English sentence starts lower case unless it starts with an acronym. */
function inlineLabel(label: string, language: Language): string {
  return language === 'en' && /^[A-Z][a-z]/.test(label)
    ? label[0].toLowerCase() + label.slice(1)
    : label;
}

/** The reference period of a seasonal label ("Nächtigungen · Sommer 2025" → "Sommer 2025"), or ''. */
function period(label: string, language: Language): string {
  const parts = label.split(' · ');
  return parts.length > 1 ? inlineLabel(parts[parts.length - 1], language) : '';
}

function interpolate(text: string, fields: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (_, field: string) => fields[field]);
}

function phrasing(municipality: string, metric: string): number {
  let hash = 2166136261;
  for (const char of municipality + ':' + metric) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  }
  return (hash >>> 0) % RANK_MESSAGES.length;
}

interface Ranked {
  row: Municipality;
  value: number;
  rank: number;
  tied: boolean;
  count: number;
}

function rankings(column: MunicipalityColumn, peers: readonly Municipality[]): Ranked[] {
  const ranked: Ranked[] = [];
  for (const row of peers) {
    const value = numericValue(column, row.index);
    if (value !== null && Number.isFinite(value)) {
      ranked.push({ row, value, rank: 0, tied: false, count: 0 });
    }
  }
  // Competition ranks. Published equality shares a rank, and id orders tied rows for stable display.
  ranked.sort((a, b) => b.value - a.value || (a.row.id < b.row.id ? -1 : 1));
  for (let i = 0; i < ranked.length; i++) {
    const current = ranked[i];
    const previous = ranked[i - 1];
    const same = previous?.value === current.value;
    current.rank = same ? previous.rank : i + 1;
    current.tied = same || ranked[i + 1]?.value === current.value;
    current.count = ranked.length;
  }
  return ranked;
}

/** A value with its unit; "≈" stays on the line of its number (no-break space). */
function display(column: MunicipalityColumn, value: number, language: Language): string {
  if (column.unit === 'MIO EUR') {
    return withApproximation(euros(value, language), value, column.method === 'modelled').replace(
      /^≈ /,
      '≈\u00a0',
    );
  }
  if (column.unit === 'share') return percent(value, language, 2);
  const unit =
    language === 'de' && column.unit === 'monuments'
      ? value <= 1
        ? 'Denkmal'
        : 'Denkmäler'
      : unitLabel(column.unit, language);
  return [
    formatValue(value, column.unit, column.method, language).text.replace(/^≈ /, '≈\u00a0'),
    unit,
  ]
    .filter(Boolean)
    .join(' ');
}

function gdpConcentration(
  gdp: MunicipalityColumn,
  population: MunicipalityColumn,
  subject: Ranked,
  peers: readonly Municipality[],
): number | undefined {
  let totalGdp = 0;
  let totalPop = 0;
  for (const row of peers) {
    const g = numericValue(gdp, row.index);
    const p = numericValue(population, row.index);
    if (g === null || p === null || p <= 0 || g < 0) return undefined;
    totalGdp += g;
    totalPop += p;
  }
  const subjectPop = numericValue(population, subject.row.index);
  if (subjectPop === null || totalGdp <= 0 || totalPop <= 0) return undefined;
  const ratio = subject.value / totalGdp / (subjectPop / totalPop);
  return ratio >= 1.5 || ratio <= 2 / 3 ? ratio : undefined;
}

const MIN_REPORTING = 5;
const MIN_DEFINING_REPORTING = 10;

// Thresholds use published units. Peers below them still count in ranks and national distributions.
const MIN_VALUE: Readonly<Record<string, number>> = {
  'gdp.total': 1,
  'workplace.total': 25,
  'unemployment.aest': 0.01,
  [POPULATION]: 100,
  'pop.density': 1,
  'education.tertiary': 0.01,
  'education.secondary': 0.01,
  'protected.nationalpark': 0.01,
  'heritage.monuments': 5,
  'tourism.summer.nights': 100,
  'tourism.winter.nights': 100,
  'elev.mean': 1,
  'built.share': 0.01,
  'climate.sunshine': 1,
  'climate.precipitation': 1,
  'climate.temperature': 0.5,
};

const DEFINING_METRICS: ReadonlySet<string> = new Set([
  'pop.density',
  'elev.mean',
  'built.share',
  'protected.nationalpark',
  'climate.sunshine',
  'climate.precipitation',
  'climate.temperature',
  'unemployment.aest',
  'education.tertiary',
  'education.secondary',
]);

function meaningful(id: string, value: number): boolean {
  const size = id === 'climate.temperature' ? Math.abs(value) : value;
  return size >= MIN_VALUE[id];
}

/** Compare like-sized measures on the same scale using the central 80% of Austrian values. */
function definingComparison(ranked: readonly Ranked[], result: Ranked) {
  if (ranked.length < MIN_DEFINING_REPORTING) return null;
  function quantile(fraction: number): number {
    const index = (ranked.length - 1) * fraction;
    const { value } = ranked[Math.floor(index)];
    return value + (ranked[Math.ceil(index)].value - value) * (index % 1);
  }
  const reference = quantile(0.5);
  const spread = quantile(0.1) - quantile(0.9); // Ranks are descending.
  const distance = Math.abs(result.value - reference);
  return spread > 0 && distance > 0 ? { reference, score: distance / spread } : null;
}

/** Ranks use all reporting peers. Briefings emit only informative, unshared ranks in the upper half. */
export function advisorBrief(
  table: ExplorerTable,
  units: readonly AdminUnit[],
  scope: AdvisorScope,
  country: string,
  language: Language,
): AdvisorBrief[] {
  const rows = municipalities(table, units).filter(({ iso }) => iso === 'AT');
  const peers =
    scope.kind === 'state'
      ? rows.filter(({ states }) => states.some(({ id }) => id === scope.id))
      : rows;
  const columns = new Map(table.columns.map((column) => [column.id, column]));
  let defining: { fact: DefiningAdvice; score: number } | undefined;

  const briefs: AdvisorBrief[] = ROLES.flatMap(({ id: role, metrics }) => {
    const statements = metrics.flatMap((id): RankAdvice[] => {
      const column = columns.get(id);
      if (!column?.sources.length) return [];
      const ranked = rankings(column, peers);
      const result =
        scope.kind === 'municipality' ? ranked.find(({ row }) => row.id === scope.id) : ranked[0];
      if (!result || !meaningful(id, result.value)) return [];
      const observation: Observation = {
        id,
        metric: column.label[language],
        place: result.row.name,
        municipalityId: result.row.id,
        region: scope.kind === 'municipality' ? country : scope.name,
        value: display(column, result.value, language),
        sources: column.sources,
      };

      if (scope.kind === 'municipality' && DEFINING_METRICS.has(id)) {
        const comparison = definingComparison(ranked, result);
        if (comparison && comparison.score > (defining?.score ?? 0)) {
          defining = {
            score: comparison.score,
            fact: {
              ...observation,
              reference: display(column, comparison.reference, language),
              reporting: ranked.length,
            },
          };
        }
      }
      if (
        result.count < MIN_REPORTING ||
        result.tied ||
        result.rank > Math.ceil(result.count / 2)
      ) {
        return [];
      }

      const population = columns.get(POPULATION);
      const concentration =
        id === 'gdp.total' && population?.sources.length
          ? gdpConcentration(column, population, result, peers)
          : undefined;
      return [
        {
          ...observation,
          rank: result.rank,
          count: result.count,
          phrasing: phrasing(result.row.id, id),
          ...(concentration === undefined
            ? {}
            : {
                concentration: concentration.toLocaleString(language, { maximumFractionDigits: 2 }),
                sources: [...new Set([...column.sources, ...population!.sources])],
              }),
        },
      ];
    });
    if (scope.kind === 'municipality') {
      statements.sort((a, b) => a.rank / a.count - b.rank / b.count);
    }
    const selected = statements.filter(
      (s, i) =>
        scope.kind !== 'municipality' || i === 0 || s.rank <= Math.max(1, Math.floor(s.count / 10)),
    );
    return selected.length ? [{ role, statements: selected }] : [];
  });
  if (defining) {
    for (const brief of briefs)
      brief.statements = brief.statements.filter(({ id }) => id !== defining?.fact.id);
    briefs.unshift({ role: 'defining', statements: [defining.fact] });
  }
  return briefs.filter(({ statements }) => statements.length);
}
