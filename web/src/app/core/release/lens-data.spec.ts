import { perCapita } from './lens-data';
import type { ValueStatus } from './release';

it('divides aligned columns, preserves zero numerators and leaves the source columns intact', () => {
  const area = { metric: 'built.area', values: [10, 0, 9] };
  const population = { metric: 'pop.total', values: [4, 5, 2] };
  expect(perCapita(area, population)).toEqual({
    metric: 'built.area',
    values: [2.5, 0, 4.5],
    status: {},
  });
  expect(area.values).toEqual([10, 0, 9]);
  expect(population.values).toEqual([4, 5, 2]);
});

it.each<{
  numerator: number | null;
  denominator: number | null;
  numeratorStatus?: ValueStatus;
  denominatorStatus?: ValueStatus;
  expected: ValueStatus;
}>([
  { numerator: null, denominator: 5, numeratorStatus: 'suppressed', expected: 'suppressed' },
  { numerator: null, denominator: 5, denominatorStatus: 'outside', expected: 'outside' },
  { numerator: 5, denominator: null, denominatorStatus: 'outside', expected: 'outside' },
  { numerator: 5, denominator: null, numeratorStatus: 'not_reported', expected: 'not_reported' },
  {
    numerator: null,
    denominator: null,
    numeratorStatus: 'suppressed',
    denominatorStatus: 'outside',
    expected: 'suppressed',
  },
  { numerator: null, denominator: null, denominatorStatus: 'outside', expected: 'outside' },
  { numerator: null, denominator: 5, expected: 'missing' },
  { numerator: 5, denominator: null, expected: 'missing' },
  { numerator: null, denominator: null, expected: 'missing' },
  { numerator: 5, denominator: 0, denominatorStatus: 'outside', expected: 'missing' },
  { numerator: null, denominator: 0, numeratorStatus: 'suppressed', expected: 'missing' },
])(
  'returns null and $expected for $numerator ($numeratorStatus) / $denominator ($denominatorStatus)',
  ({ numerator, denominator, numeratorStatus, denominatorStatus, expected }) => {
    const result = perCapita(
      { metric: 'built.area', values: [numerator], status: { 0: numeratorStatus } },
      { metric: 'pop.total', values: [denominator], status: { 0: denominatorStatus } },
    );
    expect(result.values).toEqual([null]);
    expect(result.status).toEqual({ 0: expected });
  },
);
