import type { PopulationTrend } from '../core/release/explorer-data';
import { cityRecords } from './cities-index-records';
import type { Municipality, MunicipalityColumn } from './municipalities';

function candidate(
  index: number,
  population: number | null,
  status: Municipality['status'] = 'town',
) {
  return {
    row: { index, id: String(index), name: String(index), status } as Municipality,
    population,
  };
}

const column = (values: (number | null)[], status?: MunicipalityColumn['status']) =>
  ({ values, status }) as MunicipalityColumn;

it('computes all five records from published values in the selected population', () => {
  const candidates = [
    candidate(0, 5001, 'statutory-city'),
    candidate(1, 5000),
    candidate(2, 4999),
    candidate(3, 50, 'market'),
    candidate(4, null),
    candidate(5, 6100),
  ];
  const trend: PopulationTrend = {
    years: [2020, 2023, 2026],
    values: [[4901, 4990, 5001], [4000, 3800, 5000], [500, 600, 4999], null, null, [0, 6000, 6100]],
    sources: [],
  };
  const elevation = column([50, 500, 600, 200, null, 1200], { '5': 'missing' });
  const age = column([37, 45, 40.5, 49, null, 44]);
  const records = cityRecords(candidates, elevation, age, trend);
  expect(records.map(({ kind, row, value }) => [kind, row.index, value])).toEqual([
    ['Largest', 5, 6100],
    ['Growth', 1, 0.25],
    ['Highest', 2, 600],
    ['Youngest', 0, 37],
    ['Smallest', 2, 4999],
  ]);
  expect(cityRecords([candidates[3]], elevation, age, trend).map(({ kind }) => kind)).toEqual([
    'Largest',
    'Highest',
    'Youngest',
  ]);
});

it('keeps the available records on older releases and breaks ties by release order', () => {
  const candidates = [candidate(1, 6000), candidate(0, 6000)];
  const records = cityRecords(candidates, undefined, undefined, {
    years: [2020, 2025],
    values: [
      [1, 2],
      [1, 2],
    ],
    sources: [],
  });
  expect(records.map(({ kind, row }) => [kind, row.index])).toEqual([
    ['Largest', 0],
    ['Smallest', 0],
  ]);
  expect(cityRecords([])).toEqual([]);
});

it('uses the population in the series endpoint for the growth threshold', () => {
  const records = cityRecords([candidate(0, 4999), candidate(1, 5050)], undefined, undefined, {
    years: [2020, 2026],
    values: [
      [4000, 5000],
      [500, 4999],
    ],
    sources: [],
  });
  expect(records.find(({ kind }) => kind === 'Growth')).toMatchObject({
    row: { index: 0 },
    value: 0.25,
  });
});
