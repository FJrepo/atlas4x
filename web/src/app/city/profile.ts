import type { Language } from '../core/i18n/i18n';
import { formatBounded } from '../core/format';
import { numericValue } from '../core/release/explorer-data';
import type { Municipality, MunicipalityColumn } from './municipalities';

/** "Standout" thresholds: at least 1.5 times or at most 0.67 times the national value. */
export const STANDOUT_HIGH = 1.5;
export const STANDOUT_LOW = 0.67;

export function formatGdpPerPerson(value: number, language: Language, modelled: boolean): string {
  return formatBounded(value, modelled ? 1000 : 1, (amount) =>
    (modelled ? Math.round(amount / 1000) * 1000 : amount).toLocaleString(
      language === 'de' ? 'de' : 'en-GB',
      { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 },
    ),
  );
}

export type Standout = 'high' | 'low' | null;

export function standout(value: number | null, reference: number | null): Standout {
  if (value === null || reference === null || !(reference > 0) || !(value >= 0)) return null;
  const ratio = value / reference;
  if (ratio >= STANDOUT_HIGH - Number.EPSILON) return 'high';
  if (ratio <= STANDOUT_LOW + Number.EPSILON) return 'low';
  return null;
}

/** The nearest 1, 2, 2.5 or 5 × 10^k at or above `value`, for pictogram scales. */
export function niceStep(value: number): number {
  if (!(value > 0) || !Number.isFinite(value)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (value <= step * power * (1 + 1e-9)) return Math.max(1, step * power);
  }
  return 10 * power;
}

export interface PictogramScale {
  /** People per figure (a round number). */
  perFigure: number;
  /** Figures for each value, in halves. */
  figures: number[];
}

/**
 * A shared scale for pictogram rows ("each figure ≈ N people"): the largest value fills at most
 * `maxFigures` figures. Figures are rounded to halves; any non-zero value shows at least half a figure.
 */
export function pictogramScale(values: readonly number[], maxFigures = 20): PictogramScale {
  const largest = Math.max(0, ...values.filter(Number.isFinite));
  const perFigure = niceStep(largest / maxFigures);
  return {
    perFigure,
    figures: values.map((value) => {
      if (!(value > 0)) return 0;
      return Math.max(0.5, Math.round((value / perFigure) * 2) / 2);
    }),
  };
}

/**
 * Splits `figures` figures between shares with the largest-remainder method, so the parts always
 * add up to the row (shares are clamped to [0, 1] and the remainder goes to a last "other" part).
 */
export function allocateFigures(shares: readonly number[], figures: number): number[] {
  const clamped = shares.map((share) => Math.max(0, Math.min(1, share || 0)));
  const total = clamped.reduce((sum, share) => sum + share, 0);
  const parts = total > 1 ? clamped.map((share) => share / total) : [...clamped, 1 - total];
  return largestRemainder(parts, figures);
}

/** Allocate from nonnegative weights with a positive total. Equal remainders keep the published category order. */
export function largestRemainder(weights: readonly number[], figures: number): number[] {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const scaled = weights.map((weight) => weight * figures);
  const exact = scaled.map((weight) => weight / total);
  const counts = exact.map(Math.floor);
  let left = figures - counts.reduce((sum, count) => sum + count, 0);
  const order = exact
    .map((_, index) => ({ index, rest: scaled[index] - counts[index] * total }))
    .sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    counts[index]++;
    left--;
  }
  return counts;
}

export interface ComparisonValue {
  value: number;
  count: number;
}

type Columns = ReadonlyMap<string, MunicipalityColumn>;

/** Value of a column for one row, or null. */
export function valueOf(columns: Columns, id: string, row: Municipality): number | null {
  const column = columns.get(id);
  return column ? numericValue(column, row.index) : null;
}

/** Σ numerator / Σ denominator over rows where both are published. */
function ratioOf(
  rows: readonly Municipality[],
  numerator: (row: Municipality) => number | null,
  denominator: (row: Municipality) => number | null,
): ComparisonValue | null {
  let top = 0;
  let bottom = 0;
  let count = 0;
  for (const row of rows) {
    const a = numerator(row);
    const b = denominator(row);
    if (a === null || b === null || !(b > 0)) continue;
    top += a;
    bottom += b;
    count++;
  }
  return count ? { value: top / bottom, count } : null;
}

function publishedNights(columns: Columns, row: Municipality): number | null {
  const summer = valueOf(columns, 'tourism.summer.nights', row);
  const winter = valueOf(columns, 'tourism.winter.nights', row);
  return summer === null || winter === null ? null : summer + winter;
}

/** Derived per-municipality values used by the City View and their national references. */
export const DERIVED = {
  gdpPerPerson: (columns: Columns, row: Municipality) => {
    const gdp = valueOf(columns, 'gdp.total', row);
    const pop = valueOf(columns, 'pop.total', row);
    return gdp === null || pop === null || !(pop > 0) ? null : (gdp * 1e6) / pop;
  },
  jobsPerResident: (columns: Columns, row: Municipality) => {
    const jobs = valueOf(columns, 'workplace.total', row);
    const pop = valueOf(columns, 'pop.total', row);
    return jobs === null || pop === null || !(pop > 0) ? null : jobs / pop;
  },
  monumentsPerThousand: (columns: Columns, row: Municipality) => {
    const monuments = valueOf(columns, 'heritage.monuments', row);
    const pop = valueOf(columns, 'pop.total', row);
    return monuments === null || pop === null || !(pop > 0) ? null : (monuments * 1000) / pop;
  },
  nightsPerResident: (columns: Columns, row: Municipality) => {
    const nights = publishedNights(columns, row);
    const pop = valueOf(columns, 'pop.total', row);
    return nights === null || pop === null || !(pop > 0) ? null : nights / pop;
  },
} as const;
export type DerivedId = keyof typeof DERIVED;

/**
 * Comparison value for the published municipalities of the same country.
 * Eligible-population shares use the published aggregate calculated from the unrounded AEST inputs.
 */
export function comparisonValue(
  columns: Columns,
  rows: readonly Municipality[],
  id: string,
  iso: string | undefined,
): ComparisonValue | null {
  const value = (column: string) => (row: Municipality) => valueOf(columns, column, row);
  switch (id) {
    case 'gdpPerPerson':
      return ratioOf(rows, (row) => mul(value('gdp.total')(row), 1e6), value('pop.total'));
    case 'jobsPerResident':
      return ratioOf(rows, value('workplace.total'), value('pop.total'));
    case 'monumentsPerThousand':
      return ratioOf(
        rows,
        (row) => mul(value('heritage.monuments')(row), 1000),
        value('pop.total'),
      );
    case 'nightsPerResident':
      return ratioOf(rows, (row) => publishedNights(columns, row), value('pop.total'));
    case 'education.secondary':
    case 'education.tertiary':
    case 'unemployment.aest': {
      const aggregate = iso ? columns.get(id)?.comparisonByCountry?.[iso] : undefined;
      // The published rows use the same eligible pairs as the unrounded country aggregate.
      const count = rows.filter((row) => valueOf(columns, id, row) !== null).length;
      return aggregate == null || !count ? null : { value: aggregate, count };
    }
    case 'pop.density':
      return ratioOf(rows, value('pop.total'), value('area.km2'));
    case 'workplace.density':
      return ratioOf(rows, value('workplace.total'), value('area.km2'));
  }
  const column = columns.get(id);
  if (!column) return null;
  if (column.kind === 'extensive') {
    let sum = 0;
    let count = 0;
    for (const row of rows) {
      const v = numericValue(column, row.index);
      if (v === null) continue;
      sum += v;
      count++;
    }
    return count ? { value: sum, count } : null;
  }
  const area = value('area.km2');
  return ratioOf(
    rows,
    (row) => {
      const v = numericValue(column, row.index);
      const weight = area(row);
      return v === null || weight === null ? null : v * weight;
    },
    area,
  );
}

const mul = (value: number | null, factor: number) => (value === null ? null : value * factor);

/** Rank (1 = highest) of a value among the peers' values; ties share a rank. */
export function rankAmong(
  value: number | null,
  peers: readonly (number | null)[],
): { rank: number; count: number } | null {
  if (value === null) return null;
  let rank = 1;
  let count = 0;
  for (const peer of peers) {
    if (peer === null) continue;
    count++;
    if (peer > value) rank++;
  }
  return count ? { rank, count } : null;
}
