import { expect, it } from 'vitest';
import { center } from '../grid/grid';
import {
  englishAdminName,
  indexPlaces,
  indexSearchPlaces,
  matchPlaces,
  municipalityContext,
  searchPlaceName,
  type Place,
} from './places';
import type { AdminUnit, Release } from './release';

const place = (id: string, name: string): Place => ({
  id,
  name,
  level: 'municipality',
  iso: 'XX',
  tile: 0,
  point: [0, 0],
  population: 0,
});

it('matches diacritics and sharp s and ranks exact, prefix and substring results', () => {
  const places = [
    place('1', 'Klein-Schröcken'),
    place('2', 'Schröcken am Berg'),
    place('3', 'Schröcken'),
    place('4', 'Großstraße'),
    place('5', 'Saint-Siméon'),
  ];
  expect(matchPlaces(places, '  SCHROCKEN ').map(({ id }) => id)).toEqual(['3', '2', '1']);
  expect(matchPlaces(places, 'schrocken', 2).map(({ id }) => id)).toEqual(['3', '2']);
  expect(matchPlaces(places, 'GROSSSTRASSE')).toEqual([places[3]]);
  expect(matchPlaces(places, 'Sime\u0301on')).toEqual([places[4]]);
  expect(matchPlaces(places, '   ')).toEqual([]);
});

it('matches German alternate spellings and puts literal names before equivalent spellings', () => {
  const places = [
    place('1', 'Mödlingbach'),
    place('2', 'Moedling'),
    place('3', 'Mödling'),
    place('4', 'Mödling (Bezirk)'),
    place('5', 'Äußere Mühle'),
  ];
  expect(matchPlaces(places, 'MOEDLING').map(({ id }) => id)).toEqual(['2', '3', '1', '4']);
  expect(matchPlaces(places, 'Mo\u0308dling').map(({ id }) => id)).toEqual(['3', '2', '1', '4']);
  expect(matchPlaces(places, 'schloss Moedling')).toEqual([]);
  expect(matchPlaces(places, 'Aeussere Muehle')).toEqual([places[4]]);
  expect(matchPlaces(places, 'aussere muhle')).toEqual([places[4]]);
});

it('accepts an English alias and prefers the published English label', () => {
  const native = { name: 'Wien', iso: 'AT' } as AdminUnit;
  const vienna = { ...place('vienna', 'Wien'), englishName: englishAdminName(native) };
  const site = { ...place('site', 'Donaulimes'), englishName: 'Danube Limes' };
  expect(englishAdminName({ ...native, label: { en: 'Published English' } })).toBe(
    'Published English',
  );
  expect(englishAdminName({ ...native, iso: 'DE' })).toBeUndefined();
  expect(matchPlaces([site, vienna], 'Vienna')).toEqual([vienna]);
  expect(matchPlaces([site, vienna], 'Danube')).toEqual([site]);
  expect(searchPlaceName(vienna)).toBe('Wien (Vienna)');
});

it('adds state and same-state district context and assembles ancestor tiles without duplicates', () => {
  const release = {
    units: [
      { id: 's1', iso: 'AT', name: 'First State', level: 'state', tile: null, parents: [] },
      { id: 's2', iso: 'AT', name: 'Second State', level: 'state', tile: null, parents: [] },
      { id: 'd1', iso: 'AT', name: 'North', level: 'district', tile: null, parents: ['s1'] },
      { id: 'd2', iso: 'AT', name: 'South', level: 'district', tile: null, parents: ['s1'] },
      { id: 'a', iso: 'AT', name: 'Warth', level: 'municipality', tile: 0, parents: ['d1'] },
      { id: 'b', iso: 'AT', name: 'Warth', level: 'municipality', tile: 1, parents: ['d2'] },
      { id: 'c', iso: 'AT', name: 'Warth', level: 'municipality', tile: 2, parents: ['s2'] },
    ],
    fragments: {
      tile: [0, 0, 1, 1, 2, 3],
      unit: ['a', 's1', 'b', 'a', 'c', 's1'],
      areaShare: [0.5, 0.5, 0.3, 0.7, 1, 0],
    },
    tiles: { count: 4, q: Int32Array.of(1, 2, 3, 4), r: Int32Array.of(0, 0, 0, 0) },
  } as Release;
  const { places } = indexPlaces(release);
  expect(matchPlaces(places, 'Warth')).toMatchObject([
    { id: 'a', state: 'First State', district: 'North' },
    { id: 'b', state: 'First State', district: 'South' },
    { id: 'c', state: 'Second State', district: undefined },
  ]);
  expect(places.find(({ id }) => id === 's1')?.regionTiles).toEqual([0, 1]);
  expect(places.find(({ id }) => id === 'd1')?.regionTiles).toEqual([0, 1]);
  expect(places.find(({ id }) => id === 'd2')?.regionTiles).toEqual([1]);
});

it('uses fragment area for the main municipality and the fallback tile, and population for rank', () => {
  const release = {
    units: [
      { id: 'a', name: 'A', level: 'municipality', tile: null },
      { id: 'b', name: 'B', level: 'municipality', tile: 1, centroid: [2000, 3000] },
      { id: 'c', name: 'C', level: 'district', tile: 2, centroid: center(3, 0) },
    ],
    fragments: {
      tile: [0, 1, 1, 1, 2],
      unit: ['a', 'a', 'b', 'c', 'b'],
      areaShare: [0.1, 0.65, 0.35, 0.99, 1],
      popWeight: [1, 0.9, 0.1, 0, 1],
      pop: [1, 7, 8, null, null],
    },
    tiles: { count: 3, q: Int32Array.of(1, 2, 3), r: Int32Array.of(0, 0, 0) },
  } as Release;
  const { places, municipality } = indexPlaces(release, {
    metric: 'pop.total',
    values: [null, 15, 10],
  });
  expect(places[0]).toMatchObject({ id: 'b', population: 18, point: [2000, 3000] });
  expect(places.find(({ id }) => id === 'a')).toMatchObject({
    tile: 1,
    point: center(2, 0),
    population: 8,
  });
  expect(municipality.get(1)?.unit.name).toBe('A');
  expect(matchPlaces(places, 'c')[0].level).toBe('district');
});

it('keeps canonical labels and serves suggestions before exact membership is indexed', async () => {
  const release = {
    manifest: {
      countries: [
        { iso: 'AT', role: 'full' },
        { iso: 'CH', role: 'fog' },
      ],
    },
    units: [
      { id: 's', name: 'Region', iso: 'AT', level: 'state', tile: 0, parents: [] },
      { id: 'd', name: 'District', iso: 'AT', level: 'district', tile: 0, parents: ['s'] },
      { id: 'a', name: 'Älm', iso: 'AT', level: 'municipality', tile: 1, parents: ['d'] },
      { id: 'z', name: 'Zell', iso: 'AT', level: 'municipality', tile: 2, parents: ['d'] },
      { id: 'b', name: 'Berg', iso: 'AT', level: 'municipality', tile: 3, parents: ['d'] },
      { id: 'f', name: 'Fog', iso: 'CH', level: 'municipality', tile: 4, parents: [] },
      { id: 'blank', name: ' \u00a0', iso: 'AT', level: 'municipality', tile: 4, parents: ['d'] },
    ],
    tiles: { count: 5, q: Int32Array.of(1, 2, 3, 4, 5), r: new Int32Array(5) },
    fragments: {
      tile: [2, 0, 0, 3, 4, 4],
      unit: ['a', 'z', 'a', 'b', 'f', 'blank'],
      areaShare: [0.5, 0.5, 0.5, 0.4, 0.2, 0.8],
      popWeight: [1, 0.6, 0.4, 1, 1, 0],
      pop: [5, 10, 5, null, 100, null],
    },
  } as Release;
  const canonical = indexPlaces(release);
  const summary = indexPlaces({
    ...release,
    fragments: undefined,
    placeSummary: {
      dominantMunicipality: [3, null, 2, 4, 5],
      settlementTile: [null, null, 0, 0, 3, null, null],
      settlementPopulation: [null, null, 10, 10, 0, null, null],
      populationRank: [null, null, 1, 0, 2, null, null],
    },
  });
  expect(summary.labels).toEqual(canonical.labels);
  expect(matchPlaces(summary.places, 'Älm')[0]).toMatchObject({
    id: 'a',
    level: 'municipality',
  });
  expect(matchPlaces(summary.places, 'Älm')[0].regionTiles).toBeUndefined();
  expect(matchPlaces(summary.places, 'District')[0].id).toBe('d');
  const exact = await indexSearchPlaces(release);
  expect(exact).toEqual(canonical.places);
  expect(matchPlaces(exact, 'Älm')[0].regionTiles).toEqual([2, 0]);
  expect(summary.labels[0]).toMatchObject({ id: 'z', regionWinner: true, districtWinner: true });
  for (const index of [summary, canonical]) {
    const heading = (tile: number) => {
      const unit = index.municipality.get(tile)?.unit;
      if (!unit) return undefined;
      const { district, state } = municipalityContext(unit, index.unitsById);
      return [unit.name, district?.name, state?.name];
    };
    expect(Array.from({ length: 5 }, (_, tile) => heading(tile))).toEqual([
      ['Zell', 'District', 'Region'],
      undefined,
      ['Älm', 'District', 'Region'],
      ['Berg', 'District', 'Region'],
      ['Fog', undefined, undefined],
    ]);
  }
});
