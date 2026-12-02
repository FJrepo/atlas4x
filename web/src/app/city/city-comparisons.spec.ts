import { CityComparisons } from './city-comparisons';
import type { CityProfile } from './city-profile';
import { messageText, type Language } from '../core/i18n/i18n';
import { standout } from './profile';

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

it('excludes zero values and zero references from standouts and preserves the order of ties', () => {
  const comparisons = new CityComparisons({} as CityProfile);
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

it('ranks small standouts by the raw ratio even when their display rounds to the same value', () => {
  const comparisons = new CityComparisons({} as CityProfile);
  const entries = [
    entry('less-extreme', 0.0202, 1),
    entry('high', 40, 1),
    entry('most-extreme', 0.0201, 1),
  ];
  vi.spyOn(comparisons, 'compared').mockReturnValue(
    new Map(entries.map((item) => [item.id, item])),
  );
  expect(comparisons.standouts().map(({ id }) => id)).toEqual([
    'most-extreme',
    'less-extreme',
    'high',
  ]);
});

it.each([
  ['en', ['0.02×', '0.049×', '0.05×', '1.5×']],
  [
    'de',
    [
      'das 0,02-Fache des Österreichwerts',
      'das 0,049-Fache des Österreichwerts',
      'das 0,05-Fache des Österreichwerts',
      'das 1,5-Fache des Österreichwerts',
    ],
  ],
] as const)('shows small non-zero ratios in %s', (language: Language, expected) => {
  const comparisons = new CityComparisons({
    city: () => ({ iso: 'AT' }),
    comparisonCountry: () => 'Österreich',
    i18n: {
      language: () => language,
      number: (value: number, options: Intl.NumberFormatOptions) =>
        value.toLocaleString(language, options),
      text: (key: 'cityRatio') => messageText(key, language),
    },
  } as unknown as CityProfile);
  expect(
    [0.02, 0.049, 0.05, 1.5].map((value) => comparisons.ratioText({ value, national: 1 })),
  ).toEqual(expected);
});
