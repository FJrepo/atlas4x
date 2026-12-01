import { groupLenses, groupMetrics, quickLenses } from './metric-groups';
import type { Lens, Metric } from './release';

it('groups a long catalogue by dotted prefix in display order', () => {
  const ids = [
    'built.share',
    'gdp.total',
    'ghsl.pop',
    'terrain.class',
    'pop.total',
    'elev.min',
    'slope.mean',
    'lowland.share',
    'water.share',
    'glacier.share',
    'forest.share',
    'other.metric',
    'population.total',
    'elev',
    'pop.density',
    'gdp.services',
    'built.area',
    'gdp.trade',
    'elev.mean',
    'water.area',
    'terrain.relief',
    'forest.area',
  ];
  const metrics = ids.map((id) => ({ id }) as Metric);
  const result = groupMetrics(metrics).map(({ id, metrics }) => [
    id,
    metrics.map((metric) => metric.id),
  ]);
  expect(result).toEqual([
    ['populationSettlement', ['built.share', 'pop.total', 'pop.density', 'built.area']],
    ['economyWork', ['gdp.total', 'gdp.services', 'gdp.trade']],
    [
      'terrainLandCover',
      [
        'terrain.class',
        'elev.min',
        'slope.mean',
        'lowland.share',
        'water.share',
        'glacier.share',
        'forest.share',
        'elev.mean',
        'water.area',
        'terrain.relief',
        'forest.area',
      ],
    ],
    ['populationModelInputs', ['ghsl.pop']],
    ['otherMetrics', ['other.metric', 'population.total', 'elev']],
  ]);
  expect(groupMetrics([{ id: 'gdp.total' } as Metric]).map(({ id }) => id)).toEqual([
    'economyWork',
  ]);
});

it('groups lenses by their metrics and preserves catalogue order for quick access', () => {
  const lenses = [
    ['terrain', 'terrain.class'],
    ['annual-gdp', 'gdp.total'],
    ['population', 'pop.total'],
    ['workers', 'workplace.total'],
    ['tertiary', 'education.tertiary'],
    ['national-parks', 'protected.nationalpark'],
    ['climate-temperature', 'climate.temperature'],
    ['custom', 'fixture.other'],
  ].map(([id, metric]) => ({ id, metric }) as Lens);
  expect(groupLenses(lenses).map(({ id, lenses }) => [id, lenses.map((lens) => lens.id)])).toEqual([
    ['terrainLandCover', ['terrain']],
    ['populationSettlement', ['population']],
    ['economyWork', ['annual-gdp', 'workers']],
    ['education', ['tertiary']],
    ['climateProtectedAreas', ['national-parks', 'climate-temperature']],
    ['otherMetrics', ['custom']],
  ]);
  expect(quickLenses(lenses, 'annual-gdp').map((lens) => lens.id)).toEqual([
    'terrain',
    'population',
  ]);
  expect(quickLenses([lenses[3]], 'workers')).toEqual([lenses[3]]);
});

it('puts yield pip columns and lenses in their own first group', () => {
  const metrics = ['pop.total', 'yield.food', 'yield.tourism'].map((id) => ({ id }) as Metric);
  expect(
    groupMetrics(metrics).map(({ id, metrics }) => [id, metrics.map((metric) => metric.id)]),
  ).toEqual([
    ['yields', ['yield.food', 'yield.tourism']],
    ['populationSettlement', ['pop.total']],
  ]);
  const lenses = [
    ['terrain', 'terrain.class'],
    ['population', 'pop.total'],
    ['yields', 'yield.total'],
    ['yield-food', 'yield.food'],
  ].map(([id, metric]) => ({ id, metric }) as Lens);
  expect(groupLenses(lenses).map(({ id }) => id)).toEqual([
    'terrainLandCover',
    'yields',
    'populationSettlement',
  ]);
});
