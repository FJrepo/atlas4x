import de from '../../../assets/i18n/de.json';
import en from '../../../assets/i18n/en.json';
import { countryLabel, methodLabel, unitLabel } from './i18n';

it('creates a single country formatter per language', () => {
  const formatter = vi.spyOn(Intl, 'DisplayNames');
  try {
    expect(countryLabel('AT', 'de')).toBe('Österreich');
    expect(countryLabel('CH', 'de')).toBe('Schweiz');
    expect(countryLabel('AT', 'en')).toBe('Austria');
    expect(countryLabel('CH', 'en')).toBe('Switzerland');
    expect(countryLabel('AT', 'de')).toBe('Österreich');
    expect(countryLabel('AT', 'en')).toBe('Austria');
    // The formatter cache is module state, so another test in the same worker may already have created
    // a language's formatter (CI isolation differs from local runs). Assert at most one per language.
    for (const language of ['de', 'en']) {
      const calls = formatter.mock.calls.filter(([locale]) => locale === language);
      expect(calls.length).toBeLessThanOrEqual(1);
      for (const call of calls) expect(call).toEqual([language, { type: 'region' }]);
    }
  } finally {
    formatter.mockRestore();
  }
});

describe('unitLabel', () => {
  it('translates the release unit codes', () => {
    expect(unitLabel('persons', 'en')).toBe('people');
    expect(unitLabel('persons', 'de')).toBe('Personen');
    expect(unitLabel('persons/km²', 'de')).toBe('Personen/km²');
    expect(unitLabel('share', 'de')).toBe('Anteil');
    expect(unitLabel('MIO EUR', 'de')).toBe('Mio. €');
    expect(unitLabel('MIO EUR', 'en')).toBe('million EUR');
    expect(unitLabel('nights', 'de')).toBe('Nächtigungen');
    expect(unitLabel('nights', 'en')).toBe('overnight stays');
    expect(unitLabel('nights/resident', 'de')).toBe('Nächtigungen je Einwohner');
    expect(unitLabel('pips', 'de')).toBe('Ertragspunkte');
    expect(unitLabel('pips', 'en')).toBe('yield pips');
  });

  it('shows no unit for categorical metrics and nothing for a missing unit', () => {
    expect(unitLabel('class', 'en')).toBe('');
    expect(unitLabel('class', 'de')).toBe('');
    expect(unitLabel(undefined, 'en')).toBe('');
    expect(unitLabel(null, 'de')).toBe('');
  });

  it('localizes the median age unit', () => {
    expect(unitLabel('years', 'de')).toBe('Jahre');
    expect(unitLabel('years', 'en')).toBe('years');
  });

  it('keeps physical units and unknown codes as published', () => {
    expect(unitLabel('m', 'de')).toBe('m');
    expect(unitLabel('°', 'en')).toBe('°');
    expect(unitLabel('kWh', 'de')).toBe('kWh');
  });
});

it('uses tile, map view and edition in the English interface', () => {
  for (const [key, text] of Object.entries(en)) {
    expect(text, key).not.toMatch(/\b(?:hex(?:es)?|lens(?:es)?|releases?)\b|\d\s+%|\s+…/iu);
  }
});

describe('German glossary', () => {
  const forbidden = [
    /\b(?:linsen?|hex(?:e[ns]?)?|kacheln?|release\w*|inspektor\w*|ergebnisse?\w*)\b/iu,
    /\b(?:unterdrückt\p{L}*|gesperrt\p{L}*|geheimgehalten\p{L}*|landessieger\p{L}*|nebel|rückfall)\b/iu,
    /\b(?:beschriftungsfeld|nach name filtern|landesweiter rang|nächte|übernachtungen|tertiär|tertiäranteil|pflichtschule oder keiner|city view)\b/iu,
  ];
  const codes =
    /\b(?:persons|share|nights|monuments|sites?|jobs|modelled|measured|rule|class|MIO EUR)\b/iu;

  it('keeps forbidden terms and untranslated codes out of German UI strings', () => {
    for (const [key, text] of Object.entries(de)) {
      for (const pattern of [...forbidden, codes]) {
        expect(text, key).not.toMatch(pattern);
      }
    }
  });

  it('keeps release codes out of German display labels', () => {
    for (const unit of [
      'class',
      'persons',
      'persons/km²',
      'share',
      'nights',
      'nights/resident',
      'monuments',
      'site',
      'sites',
      'jobs',
      'MIO EUR',
    ]) {
      expect(unitLabel(unit, 'de'), unit).not.toMatch(codes);
    }
    expect(methodLabel('modelled', 'de')).toBe('modelliert');
    expect(methodLabel('measured', 'de')).toBe('gemessen');
    expect(methodLabel('rule', 'de')).toBe('regelbasiert');
  });
});
