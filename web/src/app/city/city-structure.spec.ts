import { describe, expect, it } from 'vitest';
import type { MunicipalityColumn } from './municipalities';
import { CITY_STRUCTURE_TOPICS, strongestStructureStandout, structureRow } from './city-structure';
import { largestRemainder } from './profile';

const age = CITY_STRUCTURE_TOPICS[0];

function ageColumns(counts: number[], references: number[]) {
  const total = counts.reduce((sum, count) => sum + count, 0);
  const columns = new Map<string, MunicipalityColumn>();
  age.categories.forEach(([suffix], index) => {
    for (const unit of ['count', 'share']) {
      const id = `age.${suffix}.${unit}`;
      columns.set(id, {
        column: id,
        id,
        level: 'municipality',
        label: { de: suffix, en: suffix },
        unit: unit === 'count' ? 'persons' : 'share',
        kind: 'intensive',
        method: 'measured',
        aggregation: 'observation',
        sources: [],
        values: [unit === 'count' ? counts[index] : counts[index] / total, null],
        status: { '1': 'not_reported' },
        ...(unit === 'share' && { comparisonByCountry: { AT: references[index] } }),
      });
    }
  });
  return columns;
}

describe('municipal structure', () => {
  it('gives every row ten figures, breaking exact remainder ties in category order', () => {
    expect(largestRemainder([15, 25, 25, 35], 10)).toEqual([2, 3, 2, 3]);
    expect(largestRemainder([0, 1, 0, 0], 10)).toEqual([0, 10, 0, 0]);
    expect(largestRemainder([1, 1, 1], 10)).toEqual([4, 3, 3]);
  });

  it('uses each topic total and flags inclusive thresholds using published shares', () => {
    // 30 / 20 = 1.5, 13.4 / 20 = 0.67. The final 0% share is also a real observation.
    const columns = ageColumns([150, 67, 283, 0], [0.2, 0.2, 0.5, 0.1]);
    const row = structureRow(age, columns, 0)!;
    expect(row.status).toBeNull();
    if (row.status !== null) throw Error('Expected a reported distribution');
    expect(row.peoplePerFigure).toBe(50);
    expect(row.categories.map(({ figures }) => figures)).toEqual([3, 1, 6, 0]);
    expect(row.categories.map(({ flag }) => flag)).toEqual(['high', 'low', null, 'low']);
    expect(strongestStructureStandout([row])?.category.column.id).toBe('age.0to17.share');
  });

  it('distinguishes neighbouring rows from older releases and respects suppressed inputs', () => {
    const columns = ageColumns([1, 1, 1, 1], [0.25, 0.25, 0.25, 0.25]);
    expect(structureRow(age, columns, 1)?.status).toBe('not_reported');
    expect(structureRow(age, new Map(), 0)).toBeNull();
    columns.get('age.0to17.count')!.status = { '0': 'suppressed' };
    expect(structureRow(age, columns, 0)?.status).toBe('suppressed');
  });
});
