import { describe, expect, it } from 'vitest';
import type { ExplorerTable } from '../core/release/explorer-data';
import type { AdminUnit } from '../core/release/release';
import type { MunicipalityColumn } from '../city/municipalities';
import {
  ADVISOR_METRICS,
  adviceChip,
  adviceLabel,
  adviceParts,
  adviceScope,
  adviceText,
  advisorBrief,
  HIGH_IS_UNFAVOURABLE,
  speakerOf,
  type Advice,
  type RankAdvice,
} from './advice';
import short from './advice-short.json';
import voiced from './advice-text.json';

const units: AdminUnit[] = [
  { id: 'T', name: 'Tirol', level: 'state' },
  { id: 'S', name: 'Steiermark', level: 'state' },
  { id: 'i', name: 'Innsbruck', level: 'municipality', parents: ['T'] },
  { id: 'k', name: 'Kufstein', level: 'municipality', parents: ['T'] },
  { id: 'g', name: 'Graz', level: 'municipality', parents: ['S'] },
  ...Array.from({ length: 9 }, (_, i) => ({
    id: 'town-' + i,
    name: 'Town ' + i,
    level: 'municipality',
    parents: ['T'],
  })),
].map(
  (unit) =>
    ({
      iso: 'AT',
      code: unit.id,
      centroid: [0, 0],
      tile: 0,
      parents: [],
      ...unit,
    }) as AdminUnit,
);
const sample = (
  id: string,
  unit: string,
  values: (number | null)[],
  status?: MunicipalityColumn['status'],
): MunicipalityColumn => ({
  id,
  column: id,
  level: 'municipality',
  label: { en: id, de: id },
  unit,
  values: [...values, ...Array<number | null>(9).fill(null)],
  status,
  method: id === 'gdp.total' ? 'modelled' : 'measured',
  kind: 'extensive',
  aggregation: 'observation',
  sources: [id + '-source'],
});
const table: ExplorerTable = {
  units: units.slice(2).map(({ id, name, parents }, index) => ({
    id,
    name,
    parents,
    tiles: [index],
    labelTile: index,
  })),
  columns: [
    sample('gdp.total', 'MIO EUR', [1_500, 900, 15_300]),
    sample('pop.total', 'persons', [100_000, 25_000, 150_000]),
    sample('workplace.total', 'persons', [20_000, 20_000, 10_000]),
    sample('education.tertiary', 'share', [0.25, 0.1, 0.25]),
    sample('protected.nationalpark', 'share', [0.6, 0, 0.1]),
    sample('heritage.monuments', 'monuments', [22, 10, 36]),
    sample('tourism.summer.nights', 'nights', [300, null, null], {
      1: 'not_reported',
      2: 'suppressed',
    }),
    sample('tourism.winter.nights', 'nights', [95, 150, 105]),
    sample('elev.mean', 'm', [580, 510, 355]),
    sample('climate.sunshine', 'h', [1850, 1850, 1950]),
  ],
};

const brief = (id: string, data = table, language: 'de' | 'en' = 'en') =>
  advisorBrief(
    data,
    units,
    { kind: 'municipality', id, name: id },
    language === 'de' ? 'Österreich' : 'Austria',
    language,
  );

function withPeers(id: string, peers: (number | null)[]): ExplorerTable {
  const data = structuredClone(table);
  const column = data.columns.find((column) => column.id === id)!;
  column.values.splice(3, peers.length, ...peers);
  return data;
}

describe('deterministic advisor comparisons', () => {
  it('suppresses zeros, undersized values, bottom ranks, ties and small reporting sets', () => {
    const data = structuredClone(table);
    const set = (id: string, values: (number | null)[]) => {
      data.columns.find((column) => column.id === id)!.values.splice(0, values.length, ...values);
    };
    set('gdp.total', [32, 20, 12, 13, 14, 15]);
    set('pop.total', [100_000, 25_000, 50_000, 5_000, 6_000, 7_000]);
    set('protected.nationalpark', [0.005, 0, 0.001, 0, 0, 0]);
    set('workplace.total', [20_000, 20_000, 10_000, 9_000, 6_000, 7_000]);
    set('climate.sunshine', [1950, 1850, 1950, 1800, 1700, 1600]);

    const ids = (id: string) =>
      brief(id, data).flatMap(({ statements }) => statements.map((s) => s.id));
    expect(ids('i')).toContain('gdp.total');
    expect(ids('i')).not.toContain('workplace.total');
    expect(ids('i')).not.toContain('climate.sunshine');
    expect(ids('i')).not.toContain('protected.nationalpark');
    expect(ids('k')).not.toContain('protected.nationalpark');
    expect(ids('g')).toContain('pop.total');
    expect(ids('g')).not.toContain('gdp.total');
    expect(ids('g')).not.toContain('heritage.monuments'); // only three municipalities with data
  });

  it('qualifies the defining median with the actual reporting population and keeps its lineage', () => {
    const data = withPeers('elev.mean', [420, 440, 460, 480, 500, 520, 540, 560, 580]);
    data.columns.find(({ id }) => id === 'elev.mean')!.values[2] = 2500;
    // This striking share has only three reported values, so it is not a robust competitor.
    data.columns.find(({ id }) => id === 'protected.nationalpark')!.values[2] = 0.99;
    const briefs = brief('g', data, 'de');
    const [first] = briefs;
    expect(first).toMatchObject({
      role: 'defining',
      statements: [{ id: 'elev.mean', sources: ['elev.mean-source'] }],
    });
    expect(adviceText(first.statements[0], 'de')).toContain('12 Gemeinden mit Daten in Österreich');
    const english = brief('g', data)[0].statements[0];
    expect(adviceText(english, 'en')).toContain('12 municipalities with data in Austria');
    expect(
      briefs.flatMap((role) => role.statements).filter(({ id }) => id === 'elev.mean'),
    ).toHaveLength(1);
    expect(brief('g').find(({ role }) => role === 'defining')).toBeUndefined();
  });

  it('varies rank phrasing by stable id and metric in both languages', () => {
    const data = structuredClone(table);
    for (const column of data.columns.slice(0, 9)) column.values.splice(3, 3, 1, 2, 3);
    const english = brief('g', data);
    expect(english).toEqual(brief('g', data));
    const variants = (language: 'en' | 'de') =>
      brief('g', data, language)
        .flatMap(({ statements }) => statements)
        .flatMap((statement) => ('phrasing' in statement ? [statement.phrasing] : []));
    expect(new Set(variants('en')).size).toBeGreaterThan(1);
    expect(variants('de')).toEqual(variants('en'));
  });

  it('keeps GDP lineage separate when a peer denominator is missing', () => {
    const data = withPeers('gdp.total', [30, 20, 10, 5]);
    const [economy] = brief('g', data);
    expect(economy.statements).toMatchObject([
      { place: 'Graz', count: 7, sources: ['gdp.total-source'] },
    ]);
    expect(economy.statements[0]).not.toHaveProperty('concentration');
  });
});

describe('advisor voices keep the facts', () => {
  const rank = (id: string, place: number, metric = id, region = 'Tirol'): RankAdvice => ({
    id,
    metric,
    place: 'Ortsname',
    municipalityId: 'test-municipality',
    region,
    value: '1.234,5 X',
    sources: [],
    rank: place,
    count: 277,
    phrasing: 2,
  });

  it('inflects the German register value for the exact recorded heritage sentence', () => {
    const heritage = { ...rank('heritage.monuments', 1), value: '3.410 Denkmäler' };
    expect(adviceText(heritage, 'de')).toBe(
      'Mit 3.410 Denkmälern führt Ortsname die Denkmalliste in Tirol an, vor jeder anderen der 277 Gemeinden mit Daten. Ein Fest für jeden Denkmalpfleger.',
    );
    expect(adviceParts(heritage, 'de').find((part) => part.strong)?.text).toBe('3.410 Denkmälern');
  });

  it('words every advisor metric in both languages, for first place and for other ranks', () => {
    for (const language of ['de', 'en'] as const) {
      for (const id of ADVISOR_METRICS) {
        expect(voiced[language], `${language} top_${id}`).toHaveProperty([`top_${id}`]);
        expect(voiced[language], `${language} rank_${id}`).toHaveProperty([`rank_${id}`]);
      }
      expect(Object.keys(voiced[language])).toHaveLength(ADVISOR_METRICS.length * 2);
    }
  });

  it('states place, value, rank, reporting population and area in every sentence', () => {
    for (const language of ['de', 'en'] as const) {
      for (const id of ADVISOR_METRICS) {
        const label = id.startsWith('tourism') ? 'Nights · Season 2025' : 'Metric';
        for (const place of [1, 7]) {
          const text = adviceText(rank(id, place, label), language);
          expect(text, `${language} ${id} ${place}`).toContain('Ortsname');
          expect(text).toContain('1.234,5 X');
          expect(text).toContain('277');
          expect(text).toContain('Tirol');
          if (place > 1) expect(text).toContain(' 7 ');
          expect(text).not.toMatch(/\{\w+\}|undefined/);
          if (id.startsWith('tourism')) expect(text).toMatch(/[Ss]eason 2025/);
        }
      }
    }
  });

  it('varies the wording instead of repeating one rank formula', () => {
    const texts = ADVISOR_METRICS.map((id) => adviceText(rank(id, 1), 'en'));
    expect(
      texts.filter((text) => text.includes('municipalities with published figures')).length,
    ).toBeLessThan(texts.length);
    expect(texts.some((text) => /is number 1 of/.test(text))).toBe(false);
    expect(
      new Set(texts.map((text) => text.split(' ').slice(0, 3).join(' '))).size,
    ).toBeGreaterThan(10);
  });

  it('uses the article of a Bundesland and falls back for a season-less label', () => {
    expect(adviceText(rank('pop.total', 1, 'Bevölkerung', 'Steiermark'), 'de')).toContain(
      'in der Steiermark',
    );
    expect(adviceText(rank('pop.total', 3, 'Bevölkerung', 'Burgenland'), 'de')).toContain(
      'im Burgenland',
    );
    expect(adviceText(rank('pop.total', 3, 'Population', 'Steiermark'), 'en')).toContain(
      'in Steiermark',
    );
    // Without a period in the label the seasonal sentence would lose its season; the generic sentence is used.
    const generic = adviceText(rank('tourism.summer.nights', 1, 'Nächtigungen'), 'de');
    expect(generic).toContain('Nächtigungen');
    expect(generic).not.toContain('Im  ');
  });

  it('keeps the German glossary in the voiced sentences', () => {
    for (const text of Object.values(voiced.de)) {
      expect(text).not.toMatch(
        /\b(?:übernachtungen|nächte|tertiär|tertiäranteil|landessieger|höhe über nn)\b/iu,
      );
      expect(text).not.toMatch(/\bSie\b|\bIhr(?:e[mnrs]?)?\b/u);
    }
  });

  it('lets the advisor of the metric speak a defining fact', () => {
    expect(speakerOf('defining', 'elev.mean')).toBe('terrain');
    expect(speakerOf('defining', 'climate.sunshine')).toBe('climate');
    expect(speakerOf('economy', 'gdp.total')).toBe('economy');
  });
});

describe('advisor bubbles: short sentence, key figure and rank chip', () => {
  const rank = (id: string, place: number, metric = id, region = 'Tirol'): RankAdvice => ({
    id,
    metric,
    place: 'Ortsname',
    municipalityId: 'test-municipality',
    region,
    value: '1.234,5 X',
    sources: [],
    rank: place,
    count: 2092,
    phrasing: 1,
  });
  const shown = (advice: Advice, language: 'de' | 'en') =>
    adviceParts(advice, language)
      .map(({ text }) => text)
      .join('');

  it('has a short sentence for every advisor metric, first place and other ranks', () => {
    for (const language of ['de', 'en'] as const) {
      for (const id of ADVISOR_METRICS) {
        expect(short[language], `${language} top_${id}`).toHaveProperty([`top_${id}`]);
        expect(short[language], `${language} rank_${id}`).toHaveProperty([`rank_${id}`]);
      }
    }
  });

  it('drops the repeated rank and area clauses; place and value stay, rank, count and area move to the chip', () => {
    for (const language of ['de', 'en'] as const) {
      for (const id of ADVISOR_METRICS) {
        const label = id.startsWith('tourism') ? 'Nights · Season 2025' : 'Metric';
        for (const place of [1, 7]) {
          const advice = rank(id, place, label);
          const text = shown(advice, language);
          const where = `${language} ${id} ${place}`;
          expect(text, where).toContain('Ortsname');
          expect(text, where).toContain('1.234,5 X');
          expect(text, where).not.toMatch(/2[.,]092|\{\w+\}|undefined/);
          expect(text, where).not.toMatch(/Gemeinden|municipalities/);
          // The scope line above the cards names the area once; the bubbles do not repeat it.
          expect(text, where).not.toContain('Tirol');
          expect(text.split(/[.!?](?:\s|$)/).filter(Boolean), where).toHaveLength(1);
          // The full sentence is still what the voice pack speaks, area included.
          expect(adviceText(advice, language)).toContain(language === 'de' ? '2.092' : '2,092');
          if (place === 1) expect(adviceText(advice, language), where).toContain('Tirol');

          const chip = adviceChip(advice, language);
          if (HIGH_IS_UNFAVOURABLE.has(id)) {
            expect(chip.text, where).not.toMatch(/Rang|Rank/);
            continue;
          }
          expect(chip.text).toBe(
            language === 'de' ? `Rang ${place} / 2.092` : `Rank ${place} / 2,092`,
          );
          expect(chip.phoneText).toBe(
            language === 'de' ? `Rang ${place} von 2.092` : `Rank ${place} of 2,092`,
          );
          expect(chip.fact).toContain(
            language === 'de'
              ? `Rang ${place} von 2.092 Gemeinden`
              : `Rank ${place} of 2,092 municipalities`,
          );
          expect(chip.fact).toContain('in Tirol');
        }
      }
    }
  });

  it('marks the value as the one key figure', () => {
    const parts = adviceParts(rank('gdp.total', 1, 'BIP', 'Österreich'), 'de');
    expect(parts.filter(({ strong }) => strong)).toEqual([{ text: '1.234,5 X', strong: true }]);
    expect(parts.map(({ text }) => text).join('')).toBe(
      'Die größte Wirtschaftsleistung erbringt Ortsname: 1.234,5 X Bruttoinlandsprodukt.',
    );
  });

  it('words ranks of metrics where high is unfavourable as an order, not as a placing', () => {
    const rate = (place: number, region = 'Österreich') =>
      rank('unemployment.aest', place, 'Arbeitslosenquote', region);
    expect(adviceChip(rate(1), 'de')).toEqual({
      text: 'Höchster Wert / 2.092',
      phoneText: 'Höchster Wert von 2.092',
      fact: 'Höchster Wert von 2.092 Gemeinden mit veröffentlichten Werten in Österreich',
    });
    expect(adviceChip(rate(3), 'de')).toEqual({
      text: '3.-höchster Wert / 2.092',
      phoneText: '3.-höchster Wert von 2.092',
      fact: '3.-höchster Wert von 2.092 Gemeinden mit veröffentlichten Werten in Österreich',
    });
    expect(adviceChip(rate(1, 'Austria'), 'en')).toEqual({
      text: 'Highest / 2,092',
      phoneText: 'Highest of 2,092',
      fact: 'Highest of 2,092 municipalities with published figures in Austria',
    });
    const english = (place: number) => adviceChip(rate(place, 'Austria'), 'en').text;
    expect([2, 3, 4, 11, 12, 13, 21, 22, 101, 111, 1002].map(english)).toEqual(
      [
        '2nd',
        '3rd',
        '4th',
        '11th',
        '12th',
        '13th',
        '21st',
        '22nd',
        '101st',
        '111th',
        '1,002nd',
      ].map((ordinal) => `${ordinal} highest / 2,092`),
    );
    // Other metrics keep the plain placing.
    expect(adviceChip(rank('gdp.total', 1, 'BIP', 'Österreich'), 'de').text).toBe('Rang 1 / 2.092');
  });

  it('labels playback, the AI voice caption, and compact details', () => {
    expect(adviceLabel('voicePlay', 'de')).toBe('Vorlesen');
    expect(adviceLabel('voiceBadge', 'de')).toBe('KI-Stimme');
    expect(adviceLabel('more', 'de')).toBe('Quellen');
    expect(adviceLabel('voicePlay', 'en')).toBe('Read aloud');
    expect(adviceLabel('voiceBadge', 'en')).toBe('AI voice');
    expect(adviceLabel('more', 'en')).toBe('Sources');
    expect(adviceLabel('countNote', 'de')).toContain('Gemeinden mit Daten');
  });

  it('keeps articles, seasons, the GDP concentration and the generic fallback', () => {
    expect(adviceChip(rank('pop.total', 1, 'Bevölkerung', 'Steiermark'), 'de').fact).toContain(
      'in der Steiermark',
    );
    expect(adviceChip(rank('pop.total', 3, 'Bevölkerung', 'Burgenland'), 'de').fact).toContain(
      'im Burgenland',
    );
    expect(shown(rank('tourism.winter.nights', 1, 'Nächtigungen · Winter 2024/25'), 'de')).toMatch(
      /^Im Winter 2024\/25 /,
    );
    const generic = shown(rank('tourism.summer.nights', 4, 'Nächtigungen'), 'de');
    expect(generic).toBe('Nächtigungen: Ortsname erreicht 1.234,5 X.');
    const gdp = { ...rank('gdp.total', 1, 'GDP', 'Austria'), concentration: '1.74' };
    expect(shown(gdp, 'en')).toMatch(
      /highest gross domestic product: .*\. For comparison: its share of GDP is 1\.74× its population share\.$/,
    );
  });

  it('gives a defining fact its median chip with the reporting population and area', () => {
    const fact: Advice = {
      id: 'pop.density',
      metric: 'Bevölkerungsdichte',
      place: 'Graz',
      municipalityId: 'graz',
      region: 'Österreich',
      value: '≈ 2.406,4 Personen/km²',
      reference: '≈ 71,1 Personen/km²',
      reporting: 2092,
      sources: [],
    };
    expect(shown(fact, 'de')).toBe(
      'Das prägt Graz: Bevölkerungsdichte ≈ 2.406,4 Personen/km², der Median liegt bei ≈ 71,1 Personen/km².',
    );
    expect(adviceChip(fact, 'de')).toEqual({
      text: 'Median aus 2.092',
      fact: 'Median der 2.092 Gemeinden mit Daten in Österreich: ≈ 71,1 Personen/km²',
    });
    expect(adviceChip({ ...fact, region: 'Austria' }, 'en').fact).toBe(
      'Median of 2,092 municipalities with data in Austria: ≈ 71,1 Personen/km²',
    );
  });

  it('names the comparison area once', () => {
    expect(adviceScope('Steiermark', 'de')).toBe('Ränge unter den Gemeinden in der Steiermark');
    expect(adviceScope('Austria', 'en')).toBe('Ranks among municipalities in Austria');
  });

  it('keeps the German glossary in the short sentences', () => {
    for (const text of Object.values(short.de)) {
      expect(text).not.toMatch(
        /\b(?:übernachtungen|nächte|tertiär|tertiäranteil|landessieger|höhe über nn)\b/iu,
      );
      expect(text).not.toMatch(/\bSie\b|\bIhr(?:e[mnrs]?)?\b/u);
    }
  });
});
