import { TestBed } from '@angular/core/testing';
import { I18n } from './i18n/i18n';
import type { Metric } from './release/release';
import {
  activeLensReading,
  inspectorMetricValue,
  inspectorProvenance,
  inspectorReadingText,
  inspectorStatus,
  inspectorZeroReason,
} from './tile-format';

it.each([
  ['de', 9_999, '9.999', 'm²'],
  ['de', 10_000, '1,0', 'ha'],
  ['de', 99_400, '9,9', 'ha'],
  ['en', 100_000, '10', 'ha'],
  ['de', 673_639, '67', 'ha'],
  ['de', 1_000_000, '1,0', 'km²'],
  ['en', 20_432, '2.0', 'ha'],
  ['de', 24_321, '2,4', 'ha'],
  ['en', 1_543_210, '1.5', 'km²'],
  ['en', 12_345_678, '12', 'km²'],
] as const)('formats %s area %d as %s %s', (language, value, text, unit) => {
  const i18n = TestBed.inject(I18n);
  i18n.setLanguage(language);
  const metric = { unit: 'm²', method: 'measured' } as Metric;
  expect(inspectorMetricValue(i18n, metric, value)).toEqual({ text, unit });
  expect(inspectorMetricValue(i18n, { ...metric, method: 'modelled' }, value)).toEqual({
    text: `≈ ${text}`,
    unit,
  });
});

it('keeps tiny areas visible and returns percentages with a separate unit', () => {
  const i18n = TestBed.inject(I18n);
  i18n.setLanguage('en');
  expect(inspectorMetricValue(i18n, { unit: 'km²', method: 'measured' } as Metric, 0.0043)).toEqual(
    { text: '0.43', unit: 'ha' },
  );
  expect(
    inspectorMetricValue(i18n, { unit: 'share', method: 'modelled' } as Metric, 0.0311),
  ).toEqual({ text: '≈ 3.1', unit: '%' });
});

it.each([
  ['de', '≈ = Modellwert'],
  ['en', '≈ = modelled value'],
] as const)('shows the marker legend only when useful in %s', (language, legend) => {
  const i18n = TestBed.inject(I18n);
  i18n.setLanguage(language);
  const unmarked = [{ method: 'measured' }, { method: 'rule' }] as const;
  expect(inspectorProvenance(i18n, unmarked)).toBe('');
  expect(inspectorProvenance(i18n, [...unmarked, { method: 'modelled' }])).toBe(legend);
});

it('marks a modelled category and resolves its localized label', () => {
  const i18n = TestBed.inject(I18n);
  i18n.setLanguage('de');
  const metric = {
    unit: 'class',
    method: 'modelled',
    scale: {
      type: 'categorical',
      categories: [{ code: 'mountains', label: { de: 'Gebirge', en: 'Mountains' }, color: '#abc' }],
    },
  } as Metric;
  expect(inspectorMetricValue(i18n, metric, 'mountains')).toEqual({ text: '≈ Gebirge', unit: '' });
});

it.each([
  ['MIO EUR', 0.42, '≈ 420', 'Tsd. €'],
  ['MIO EUR', 0.00000001, '< 1 €', ''],
  ['persons', 0.35, '< 1', 'Person'],
  ['jobs', 0.00000001, '< 1', 'beschäftigte Person'],
  ['persons/km²', 0.368, '≈ 0,37', 'Personen/km²'],
  ['nights/resident', 0.371, '≈ 0,37', 'Nächt./Einw.'],
  ['share', 0.00374, '≈ 0,37', '%'],
  ['share', 0.000000003, '< 0,0001', '%'],
  ['km²', 0.003, '≈ 0,3', 'ha'],
  ['ha', 0.005, '≈ 50', 'm²'],
  ['m²', 0.0000001, '< 1', 'm²'],
  ['m²', 0, '0', 'm²'],
  ['MIO EUR', 0, '0', 'Mio. €'],
  ['persons', -0, '0', 'Personen'],
] as const)('formats %s value %s distinctly from missing data', (unit, value, text, unitLabel) => {
  const i18n = TestBed.inject(I18n);
  i18n.setLanguage('de');
  expect(inspectorMetricValue(i18n, { unit, method: 'modelled' }, value)).toMatchObject({
    text,
    unit: unitLabel,
  });
});

it('qualifies the smallest modelled step and cites zero building area only when published', () => {
  const i18n = TestBed.inject(I18n);
  i18n.setLanguage('en');
  const metric = { id: 'gdp.total', unit: 'MIO EUR', method: 'modelled' } as const;
  expect(inspectorMetricValue(i18n, metric, 0.01).resolution).toContain(
    'below the model resolution',
  );
  expect(inspectorMetricValue(i18n, metric, 0.02).resolution).toBeUndefined();
  expect(inspectorMetricValue(i18n, metric, 0).resolution).toBeUndefined();
  expect(inspectorZeroReason(i18n, metric, 0)).toBe('no non-residential floor area in this tile');
  expect(inspectorZeroReason(i18n, metric, null)).toBe('modelled value is exactly zero');
  expect(inspectorZeroReason(i18n, metric, 20)).toBe('modelled value is exactly zero');
  expect(inspectorStatus(i18n, 'missing')).toBe('no data');
  expect(inspectorStatus(i18n, 'suppressed')).toBe(i18n.text('status_suppressed'));
});

describe.each(['de', 'en'] as const)('inspector reading precision in %s', (language) => {
  const de = language === 'de';
  const densityUnit = de ? 'Personen/km²' : 'people/km²';
  const person = de ? 'Person' : 'person';
  const people = de ? 'Personen' : 'people';
  const thousands = de ? 'Tsd. €' : 'thousand €';
  const millions = de ? 'Mio. €' : 'million EUR';
  const densityBound = de ? '< 0,1' : '< 0.1';

  it.each([
    [0, '0', '0', `0 ${people}`, `0 ${millions}`],
    [1e-10, '< 1', densityBound, `< 1 ${person}`, de ? '< 1 €' : '< €1'],
    [0.004, '< 1', densityBound, `< 1 ${person}`, `≈ 4 ${thousands}`],
    [0.04, '< 1', densityBound, `< 1 ${person}`, `≈ 40 ${thousands}`],
    [0.3, '< 1', de ? '≈ 0,3' : '≈ 0.3', `< 1 ${person}`, `≈ 300 ${thousands}`],
    [0.96, '< 1', de ? '≈ 0,96' : '≈ 0.96', `< 1 ${person}`, `≈ 960 ${thousands}`],
    [1, '1', '≈ 1', `≈ 1 ${people}`, `≈ 1 ${millions}`],
    [12, '12', '≈ 12', `≈ 12 ${people}`, `≈ 12 ${millions}`],
  ] as const)('formats %s according to each displayed unit', (value, area, density, count, gdp) => {
    const i18n = TestBed.inject(I18n);
    i18n.setLanguage(language);
    const read = (unit: string, method: Metric['method'] = 'modelled') =>
      inspectorReadingText(i18n, inspectorMetricValue(i18n, { unit, method }, value));

    expect(read('m²', 'measured')).toBe(`${area} m²`);
    expect(read('persons/km²')).toBe(`${density} ${densityUnit}`);
    expect(read('persons')).toBe(count);
    expect(read('MIO EUR')).toBe(gdp);
  });

  it('keeps the threshold and a realistic fractional density visible', () => {
    const i18n = TestBed.inject(I18n);
    i18n.setLanguage(language);
    const density = { unit: 'persons/km²', method: 'modelled' } as const;
    expect(inspectorMetricValue(i18n, density, 0.1).text).toBe(de ? '≈ 0,1' : '≈ 0.1');
    expect(inspectorMetricValue(i18n, density, 0.4).text).toBe(de ? '≈ 0,4' : '≈ 0.4');
    expect(inspectorMetricValue(i18n, { unit: 'MIO EUR', method: 'modelled' }, 1e-6)).toMatchObject(
      {
        text: '≈ 1',
        unit: '€',
      },
    );
  });
});

it('reads the active lens column with its allocation method and unavailable status', () => {
  const i18n = TestBed.inject(I18n);
  i18n.setLanguage('de');
  const label = { de: 'Bevölkerung', en: 'Population' };
  const metric = { unit: 'persons', method: 'modelled' } as Metric;
  const lens = { id: 'population', metric: 'pop.total', label, palette: 'sequential' } as const;
  const data = {
    metric: 'pop.total',
    values: [1366.8, null],
    status: { 1: 'suppressed' },
  } as const;
  const column = { ...data, values: [...data.values] };
  expect(activeLensReading(i18n, lens, metric, column, 0, 'Personen')).toEqual({
    label: 'Bevölkerung',
    text: '≈ 1.367',
    unit: 'Personen',
    method: 'modelliert',
  });
  expect(activeLensReading(i18n, lens, metric, column, 1, 'Personen')).toMatchObject({
    text: '—',
    unit: '',
    method: i18n.text('status_suppressed'),
  });
});

it.each([
  ['en', '≈ €7.2bn', '34.9%'],
  ['de', '≈ 7,2\u00a0Mrd. €', '34,9 %'],
] as const)('formats compact tile amounts and percentages in %s', (language, money, share) => {
  const i18n = TestBed.inject(I18n);
  i18n.setLanguage(language);
  const gdp = { unit: 'MIO EUR', method: 'modelled' } as const;
  expect(
    inspectorReadingText(i18n, inspectorMetricValue(i18n, gdp, 7204.41, { compactModelled: true })),
  ).toBe(money);
  expect(inspectorMetricValue(i18n, gdp, 7204.41).text).toBe(
    language === 'en' ? '≈ 7,204.41' : '≈ 7.204,41',
  );
  expect(
    inspectorReadingText(
      i18n,
      inspectorMetricValue(i18n, { unit: 'share', method: 'measured' }, 0.3488),
    ),
  ).toBe(share);
});

it.each([
  ['de', 'Denkmal', 'Denkmäler'],
  ['en', 'monument', 'monuments'],
] as const)('inflects displayed monument counts in %s', (language, singular, plural) => {
  const i18n = TestBed.inject(I18n);
  i18n.setLanguage(language);
  const reading = (value: number, method: 'measured' | 'modelled' = 'measured') =>
    inspectorReadingText(i18n, inspectorMetricValue(i18n, { unit: 'monuments', method }, value));
  expect(reading(0)).toBe(`0 ${plural}`);
  expect(reading(1)).toBe(`1 ${singular}`);
  expect(reading(2)).toBe(`2 ${plural}`);
  expect(reading(1.2, 'modelled')).toBe(`≈ 1 ${singular}`);
});
