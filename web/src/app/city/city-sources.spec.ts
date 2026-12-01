import { TestBed } from '@angular/core/testing';
import { I18n } from '../core/i18n/i18n';
import type { Credit, Metric } from '../core/release/release';
import { citySourceGroups } from './city-sources';

it('groups city datasets by publisher and localizes their indicator dates', () => {
  const i18n = TestBed.inject(I18n);
  i18n.setLanguage('de');
  const credits: Credit[] = [
    ['statat-population-2026', 'Bevölkerung zu Jahresbeginn'],
    ['statat-aest-municipal', 'Municipal indicators from Abgestimmte Erwerbsstatistik'],
    ['statat-municipality-list', 'Gemeindeverzeichnis'],
    ['osm', 'OpenStreetMap (Geofabrik extracts)'],
    ['unused', 'Unused'],
  ].map(([source, name]) => ({
    source,
    name,
    licence: source === 'statat-population-2026' ? 'CC BY 4.0' : 'Test licence',
    attribution: name,
    url: 'https://example.test/',
  }));
  const metrics = new Map<string, Metric>([
    [
      'pop.total',
      {
        referencePeriod: '2026',
        referencePeriodByArea: [
          { scope: 'full', iso: 'AT', date: '2026-01-01' },
          { scope: 'full', iso: 'LI', date: '2025-12-31' },
        ],
      } as Metric,
    ],
    ['pop.density', { referencePeriod: 'Österreich: 1.1.2026' } as Metric],
    ['workplace.total', { referencePeriod: '2024-10-31' } as Metric],
    ['yield.production', { referencePeriod: '2024-10-31; 2025-01-01' } as Metric],
  ]);
  const lineage = [
    {
      id: 'pop.total',
      sources: ['statat-population-2026'],
      label: { de: 'Bevölkerung', en: 'Population' },
    },
    {
      id: 'pop.density',
      sources: ['statat-population-2026'],
      label: { de: 'Bevölkerungsdichte', en: 'Population density' },
    },
    {
      id: 'workplace.total',
      sources: ['statat-aest-municipal'],
      label: { de: 'Arbeitsplätze', en: 'Jobs' },
    },
    {
      id: 'yield.production',
      sources: ['statat-aest-municipal'],
      label: { de: 'Produktion', en: 'Production' },
    },
    { id: 'area.km2', sources: ['statat-municipality-list', 'osm'] },
  ];
  const groups = citySourceGroups(i18n, credits, lineage, metrics, 'AT');
  expect(groups).toEqual([
    {
      publisher: 'Statistik Austria',
      originalTitles: true,
      datasets: [
        {
          credit: credits[0],
          periods: [
            {
              period: 'Österreich: 1.1.2026',
              indicators: ['Bevölkerung', 'Bevölkerungsdichte'],
            },
          ],
        },
        {
          credit: credits[1],
          periods: [
            { period: '31.10.2024', indicators: ['Arbeitsplätze', 'Produktion'] },
            { period: '1.1.2025', indicators: ['Produktion'] },
          ],
        },
        { credit: credits[2], periods: [] },
      ],
    },
    {
      publisher: 'OpenStreetMap',
      originalTitles: true,
      datasets: [{ credit: credits[3], periods: [] }],
    },
  ]);

  i18n.setLanguage('en');
  expect(citySourceGroups(i18n, credits, lineage, metrics, 'AT')).toMatchObject([
    { publisher: 'Statistics Austria', originalTitles: true },
    { publisher: 'OpenStreetMap', originalTitles: false },
  ]);
});
