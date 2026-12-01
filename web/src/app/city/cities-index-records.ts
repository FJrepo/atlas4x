import { numericValue, type PopulationTrend } from '../core/release/explorer-data';
import { CITY_POPULATION, type Municipality, type MunicipalityColumn } from './municipalities';

export const RECORD_ELEVATION = 'elev.mean';
export const RECORD_MEDIAN_AGE = 'age.median';
const GROWTH_FROM = 2020;
const GROWTH_TO = 2026;

interface Candidate {
  row: Municipality;
  population: number | null;
}

export interface CityRecord {
  row: Municipality;
  value: number;
  kind: 'Largest' | 'Growth' | 'Highest' | 'Youngest' | 'Smallest';
}

export function cityRecords(
  candidates: readonly Candidate[],
  elevation?: MunicipalityColumn,
  medianAge?: MunicipalityColumn,
  trend?: PopulationTrend | null,
): CityRecord[] {
  const fromIndex = trend?.years.indexOf(GROWTH_FROM) ?? -1;
  const toIndex = trend?.years.indexOf(GROWTH_TO) ?? -1;

  function best(
    kind: CityRecord['kind'],
    valueFor: (candidate: Candidate) => number | null,
    direction = 1,
  ): CityRecord[] {
    let record: CityRecord | undefined;
    for (const candidate of candidates) {
      const value = valueFor(candidate);
      if (value === null) continue;
      if (
        !record ||
        (value - record.value) * direction > 0 ||
        (value === record.value && candidate.row.index < record.row.index)
      ) {
        record = { kind, row: candidate.row, value };
      }
    }
    return record ? [record] : [];
  }

  return [
    ...best('Largest', ({ population }) => population),
    ...best('Growth', ({ row }) => {
      if (trend?.status?.[row.index]) return null;
      const values = trend?.values[row.index];
      const from = values?.[fromIndex];
      const to = values?.[toIndex];
      if (from === undefined || from <= 0 || to === undefined || to < CITY_POPULATION) return null;
      return (to - from) / from;
    }),
    ...best('Highest', ({ row }) => (elevation ? numericValue(elevation, row.index) : null)),
    ...best('Youngest', ({ row }) => (medianAge ? numericValue(medianAge, row.index) : null), -1),
    ...best(
      'Smallest',
      ({ row, population }) =>
        row.status === 'statutory-city' || row.status === 'town' ? population : null,
      -1,
    ),
  ];
}
