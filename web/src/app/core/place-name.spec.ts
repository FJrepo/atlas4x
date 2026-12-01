import { expect, it } from 'vitest';
import { filterMunicipalities, municipalities } from '../city/municipalities';
import { explorerRows, filterRows } from '../explorer/explorer-rows';
import { matchPlaces, type Place } from './release/places';

it('uses the same case, accent and German folds in the three place lists', () => {
  const name = 'Äußere Mühle bei Mödling-Siméon';
  const places: Place[] = [
    {
      id: 'AT:a',
      name,
      iso: 'AT',
      level: 'municipality',
      tile: 0,
      point: [0, 0],
      population: 0,
    },
  ];
  const units = [{ id: 'AT:a', name, parents: [], tiles: [0], labelTile: 0 }];
  const cities = municipalities({ units, columns: [] }, []);
  const explorer = explorerRows(units, new Map());
  for (const query of ['AEUSSERE MUEHLE', 'aussere muhle', 'Moedling', 'mo\u0308dling', 'SIMEON']) {
    expect(
      matchPlaces(places, query).map((place) => place.id),
      query,
    ).toEqual(['AT:a']);
    expect(
      filterRows(explorer, query, '').map((row) => row.id),
      query,
    ).toEqual(['AT:a']);
    expect(
      filterMunicipalities(cities, 'cities', undefined, query).map(({ row }) => row.id),
      query,
    ).toEqual(['AT:a']);
  }
});
