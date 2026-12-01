import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { explorerData } from './explorer-data';
import { inspectedPlace, inspectorPlaceName, municipalityOnMap } from './inspected-place';
import type { PlaceSummary } from './map-view';
import { indexPlaces } from './places';
import type { AdminUnit, Manifest, Release } from './release';

const releases = resolve(process.cwd(), '../data/releases');
const aliases = resolve(releases, 'aliases.json');
const edition = existsSync(aliases)
  ? (JSON.parse(readFileSync(aliases, 'utf8')).at as string | undefined)
  : undefined;
const installed = !!edition && existsSync(resolve(releases, edition, 'view/places.json'));

it.skipIf(!installed)(
  'keeps the chosen headline for all Austrian municipality map actions',
  async () => {
    const read = <T>(path: string): T =>
      JSON.parse(readFileSync(resolve(releases, edition!, path), 'utf8'));
    const manifest = read<Manifest>('manifest.json');
    const admin = read<AdminUnit[]>('admin/units.json');
    const summary = read<PlaceSummary>('view/places.json');
    const table = await explorerData(
      (path) => Object.hasOwn(manifest.files, path),
      summary.dominantMunicipality.length,
      async <T>(path: string) => read<T>(path),
    ).level('municipality', []);
    const at = new Map(
      admin
        .filter(({ iso, level }) => iso === 'AT' && level === 'municipality')
        .map((unit) => [unit.id, unit.name]),
    );
    const rows = table.units.filter(({ id }) => id.startsWith('AT:'));
    expect(at.size).toBe(2092);
    expect(rows).toHaveLength(at.size);

    const mismatched: string[] = [];
    let disputedAnchors = 0;
    for (const row of rows) {
      const choice = municipalityOnMap(row);
      const tileOwner = summary.dominantMunicipality[choice.tile];
      const tileName = tileOwner === null ? undefined : admin[tileOwner]?.name;
      const expected = at.get(row.id);
      if (tileName !== expected) disputedAnchors++;
      if (
        inspectorPlaceName(choice, tileName, 'de') !== expected ||
        inspectorPlaceName(choice, tileName, 'en') !== expected ||
        !choice.regionTiles.includes(choice.tile)
      )
        mismatched.push(row.id);
    }
    expect(disputedAnchors).toBeGreaterThan(0);
    expect(mismatched).toEqual([]);
  },
);

it('groups all published lake fields, uses the largest fragment and marks foreign coverage', () => {
  const release = {
    manifest: { countries: [{ iso: 'AT', role: 'full' }] },
    units: [],
    tiles: {
      count: 4,
      q: Int32Array.of(4, 5, 6, 7),
      r: Int32Array.of(1, 1, 1, 1),
      country: ['AT', 'CH', 'DE', 'DE'],
    },
    lakes: new Map([
      [0, [{ name: 'Bodensee', tile: 0, areaKm2: 3 }]],
      [1, [{ name: 'Bodensee', tile: 1, areaKm2: 10 }]],
      [2, [{ name: 'Bodensee', tile: 2, areaKm2: 5 }]],
      [3, [{ name: 'Chiemsee', tile: 3, areaKm2: 9 }]],
    ]),
  } as unknown as Release;
  const { places } = indexPlaces(release);
  const lake = inspectedPlace(places.find(({ name }) => name === 'Bodensee'));
  expect(lake).toMatchObject({
    tile: 1,
    regionTiles: [0, 1, 2],
    lakeCountries: { foreign: ['CH', 'DE'], partly: true },
  });
  expect(inspectorPlaceName(lake, 'Romanshorn', 'de')).toBe('Bodensee');
  expect(inspectorPlaceName(lake, 'Romanshorn', 'en')).toBe('Lake Constance');
  expect(places.find(({ name }) => name === 'Chiemsee')?.lakeCountries).toEqual({
    foreign: ['DE'],
    partly: false,
  });
});
