import { CityComparisons } from './city-comparisons';
import type { CityProfile } from './city-profile';
import { standout } from './profile';

it('excludes zero values and zero references from standouts and preserves the order of ties', () => {
  const comparisons = new CityComparisons({} as CityProfile);
  const entry = (id: string, value: number, national: number) => ({
    id,
    label: id,
    value,
    national,
    text: String(value),
    nationalText: String(national),
    comparisonLabel: 'Austria',
    coverage: '1 municipality with data',
    standout: standout(value, national),
    columns: [id],
  });
  const entries = [
    entry('zero-local', 0, 10),
    entry('high', 20, 10),
    entry('low', 10, 20),
    entry('zero-national', 1, 0),
    entry('strongest', 30, 10),
  ];
  vi.spyOn(comparisons, 'compared').mockReturnValue(
    new Map(entries.map((item) => [item.id, item])),
  );

  expect(comparisons.standouts().map(({ id }) => id)).toEqual(['strongest', 'high', 'low']);
  expect(comparisons.entry('zero-local')?.value).toBe(0);
});
