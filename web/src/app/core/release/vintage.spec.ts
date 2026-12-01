import type { Metric } from './release';
import { dataVintage, editionName, editionSequence, formatPeriod } from './vintage';

const metric = (id: string, referencePeriod: string): Metric =>
  ({ id, label: { de: id, en: id }, referencePeriod }) as Metric;

describe('data vintage', () => {
  it('uses the facts sequence as a human edition name and falls back to the manifest title', () => {
    const title = { de: 'Österreich', en: 'Austria' };
    expect(editionName({ title, facts: 'at-2026.15' }, 'de')).toBe(
      'Österreich · Ausgabe 15 (2026)',
    );
    expect(editionName({ title, facts: 'at-2026.15' }, 'en')).toBe('Austria · Edition 15 (2026)');
    expect(editionName({ title, facts: 'mock-0.1' }, 'en')).toBe('Austria');
  });

  it('uses locale and the facts sequence for compact picker labels', () => {
    expect(editionSequence('at-2026.16', 'de')).toBe('Ausgabe 16 (2026)');
    expect(editionSequence('at-2026.16.r2', 'en')).toBe('Edition 16 (2026)');
    expect(editionSequence('mock-0.1', 'en')).toBeUndefined();
  });

  it('sorts observations within each canonical topic by the complete period end', () => {
    const vintage = dataVintage(
      [
        metric('unemployment.ams', '2026-01-31'),
        metric('tourism.winter.nights', '2024-11/2025-04'),
        metric('climate.temperature', '1991–2020'),
        metric('workplace.total', '2024-10-31'),
        metric('pop.total', '2026-01-01'),
        metric('education.tertiary', '2024-10-31'),
        metric('elev.mean', '2011–2015'),
        metric('unemployment.test', '2026-10-31'),
      ],
      'en',
    );
    expect(vintage).toMatchObject({ from: 2015, to: 2026 });
    expect(vintage?.groups.map(({ id }) => id)).toEqual([
      'populationSettlement',
      'economyWork',
      'education',
      'terrainLandCover',
      'climateProtectedAreas',
      'heritageTourism',
    ]);
    expect(vintage?.groups[1]?.rows.map(({ period }) => period)).toEqual([
      '31 October 2026',
      '31 January 2026',
      '31 October 2024',
    ]);
    expect(vintage?.groups[1]?.summary).toBe('As of 31 October 2026');
    expect(dataVintage([metric('x', '')], 'en')).toBeNull();
  });

  it.each([
    [
      'de',
      'Wikidata-Stand 2026',
      'Sommersaison 2025 (Mai–Okt.) · Wintersaison 2024/25 (Nov.–Apr.)',
    ],
    [
      'en',
      'Wikidata snapshot 2026',
      'Summer season 2025 (May–Oct) · Winter season 2024/25 (Nov–Apr)',
    ],
  ] as const)('localizes seasonal and composite periods in %s', (language, wikidata, seasons) => {
    const vintage = dataVintage(
      [
        metric('yield.tourism', '2025-05/2025-10; 2024-11/2025-04'),
        metric('yield.culture', '2026; Wikidata snapshot'),
      ],
      language,
    );
    expect(vintage?.groups).toHaveLength(1);
    expect(vintage?.groups[0]?.rows.map(({ period }) => period)).toEqual([wikidata, seasons]);
  });

  it('uses the full-coverage date for the summary and keeps the localised area breakdown', () => {
    const period = 'Full AT 2026-01-01, full LI 2025-12-31, fog 2021-01-01';
    const population: Metric = {
      ...metric('pop.total', period),
      referencePeriodByArea: [
        { scope: 'full', iso: 'AT', date: '2026-01-01' },
        { scope: 'full', iso: 'LI', date: '2025-12-31' },
        { scope: 'fog', iso: 'CH', date: '2021-01-01' },
        { scope: 'fog', iso: 'DE', date: '2021-01-01' },
      ],
    };
    expect(dataVintage([population], 'de')?.groups[0]).toMatchObject({
      summary: 'Stand 1. Jänner 2026',
      rows: [
        {
          period:
            'Österreich: 1. Jänner 2026 · Liechtenstein: 31. Dezember 2025 · Nachbargebiete: 1. Jänner 2021',
        },
      ],
    });
    expect(formatPeriod(population, 'de')).toBe(
      'Österreich: 1.1.2026 · Liechtenstein: 31.12.2025 · Nachbargebiete: 1.1.2021',
    );
    expect(dataVintage([metric('pop.total', period)], 'en')?.groups[0].rows[0].period).toBe(
      'Full AT 1 January 2026, full LI 31 December 2025, fog 1 January 2021',
    );
  });
});
