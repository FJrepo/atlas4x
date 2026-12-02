import {
  compactCount,
  euros,
  explorerNumberFormat,
  formatValue,
  percent,
  populationCount,
} from './format';

it.each([
  [0.017, '1.7%', '1,7 %'],
  [0.0001, '0.01%', '0,01 %'],
  [0, '0%', '0 %'],
  [1, '100%', '100 %'],
])('formats an Explorer share of %s as %s / %s', (value, en, de) => {
  expect(explorerNumberFormat('en', 'share').format(value)).toBe(en);
  expect(explorerNumberFormat('de', 'share').format(value)).toBe(de);
  expect(explorerNumberFormat('en', 'persons').format(value)).toBe(String(value));
});

it.each([
  [67.3639, '67', '67'],
  [2.5432, '2.5', '2,5'],
  [0.004321, '< 0.1', '< 0,1'],
  [0.4321, '0.43', '0,43'],
])('uses the same area precision for Inspector and Explorer values of %s', (value, en, de) => {
  expect(explorerNumberFormat('en', 'km²').format(value)).toBe(en);
  expect(explorerNumberFormat('de', 'ha').format(value)).toBe(de);
  expect(formatValue(value, 'km²', 'modelled', 'en').text).toBe(
    en.startsWith('<') ? en : `≈ ${en}`,
  );
});

it.each([
  [2_040_000, '2.04M', '2,04 Mio.'],
  [306_971, '306,971', '306.971'],
])('keeps population badge precision for %s', (value, en, de) => {
  expect(populationCount(value, 'de')).toBe(de);
  expect(populationCount(value, 'en')).toBe(en);
});

describe('badge numbers', () => {
  it.each([
    [1_982_097, '2M', '2 Mio.'],
    [1_904_000, '1.9M', '1,9 Mio.'],
    [306_971, '307K', '307 Tsd.'],
    [9_480, '9.5K', '9,5 Tsd.'],
    [20_100, '20K', '20 Tsd.'],
    [999_960, '1M', '1 Mio.'],
    [12_400_000, '12M', '12 Mio.'],
    [842, '842', '842'],
    [0, '0', '0'],
  ])('formats %s as %s / %s', (value, en, de) => {
    expect(compactCount(value, 'en')).toBe(en);
    expect(compactCount(value, 'de')).toBe(de);
  });

  it('keeps the sign and marks non-finite values', () => {
    expect(compactCount(-2_500, 'en')).toBe('-2.5K');
    expect(compactCount(Number.NaN, 'de')).toBe('–');
  });
});

describe('value formatting', () => {
  it.each([
    [0, '0', '0', '0', '0'],
    [1e-10, '< 1', '< 0,1', '< 1', '< 0.000001'],
    [0.004, '< 1', '< 0,1', '< 1', '≈ 0.004'],
    [0.04, '< 1', '< 0,1', '< 1', '≈ 0.04'],
    [0.3, '< 1', '≈ 0,3', '< 1', '≈ 0.3'],
    [0.96, '< 1', '≈ 0,96', '< 1', '≈ 0.96'],
    [1, '1', '≈ 1', '≈ 1', '≈ 1'],
    [12, '12', '≈ 12', '≈ 12', '≈ 12'],
  ])('uses the unit precision for %s in both locales', (value, area, density, count, millions) => {
    for (const language of ['en', 'de'] as const) {
      expect(formatValue(value, 'm²', 'measured', language).text).toBe(area);
      expect(formatValue(value, 'persons', 'modelled', language).text).toBe(count);
      expect(formatValue(value, 'persons/km²', 'modelled', language).text).toBe(
        language === 'de' ? density : density.replace(',', '.'),
      );
      expect(formatValue(value, 'MIO EUR', 'modelled', language).text).toBe(
        language === 'en' ? millions : millions.replace('.', ','),
      );
    }
  });

  it.each(['en', 'de'] as const)('keeps sub-unit count boundaries in %s', (language) => {
    for (const [value, expected, reading] of [
      [0, '0', '0'],
      [Number.MIN_VALUE, '< 1', '< 1'],
      [-0.99, '> -1', '> -1'],
      [0.99, '< 1', '< 1'],
      [1, '1', '≈ 1'],
      [1.5, '2', '≈ 2'],
    ] as const) {
      expect(compactCount(value, language)).toBe(expected);
      expect(formatValue(value, 'jobs', 'modelled', language).text).toBe(reading);
    }
  });

  it('uses a whole-euro bound in currency cards', () => {
    expect(euros(1.2e-10, 'en')).toBe('< €1');
    expect(euros(1.2e-10, 'de')).toBe('< 1\u00a0€');
    expect(euros(1e-6, 'en')).toBe('€1');
    expect(euros(0, 'de')).toBe('0');
  });

  it('shows allocated counts as whole numbers with ≈', () => {
    expect(formatValue(564_385.9, 'nights', 'modelled', 'en')).toEqual({
      text: '≈ 564,386',
      approximate: true,
    });
    expect(formatValue(564_385.9, 'nights', 'modelled', 'de').text).toBe('≈ 564.386');
    expect(formatValue(12.4, 'monuments', 'measured', 'en').text).toBe('12.4');
  });

  it('distinguishes positive fractions from zero', () => {
    expect(formatValue(0.1, 'persons', 'modelled', 'en')).toEqual({
      text: '< 1',
      approximate: false,
    });
    expect(formatValue(0.8, 'persons', 'modelled', 'de').text).toBe('< 1');
    expect(formatValue(0, 'persons', 'modelled', 'en').text).toBe('0');
  });

  it('keeps exact source counts unmarked', () => {
    expect(formatValue(306_971, 'persons', 'measured', 'en')).toEqual({
      text: '306,971',
      approximate: false,
    });
    expect(formatValue(916, 'monuments', 'measured', 'de').text).toBe('916');
  });

  it('localizes shares as percentages and marks modelled ratios and estimated amounts', () => {
    expect(formatValue(0.0311, 'share', 'measured', 'en').text).toBe('3.1%');
    expect(formatValue(0.0311, 'share', 'measured', 'de').text).toBe('3,1\u00a0%');
    expect(formatValue(0.039, 'share', 'modelled', 'en').text).toBe('≈ 3.9%');
    expect(formatValue(0.0001, 'share', 'measured', 'en').text).toBe('0.01%');
    expect(formatValue(1e-10, 'share', 'estimated', 'de').text).toBe('< 0,0001\u00a0%');
    expect(formatValue(2406.4, 'persons/km²', 'modelled', 'en').text).toBe('≈ 2,406.4');
    expect(formatValue(33.33, 'MIO EUR', 'estimated', 'de').text).toBe('≈ 33,33');
    expect(formatValue(12, 'm', 'rule', 'en').text).toBe('12');
  });

  it('formats shares and euros', () => {
    expect(percent(0.31, 'en')).toBe('31%');
    expect(percent(0.031, 'de').replace(/\s/g, ' ')).toBe('3,1 %');
    expect(euros(15_319.84, 'en')).toBe('€15.3bn');
    expect(euros(15_319.84, 'de').replace(/\s/g, ' ')).toBe('15,3 Mrd. €');
  });
});
