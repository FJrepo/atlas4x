import { center, tileKey } from '../core/grid/grid';
import type { MunicipalityLabel } from '../core/release/places';
import type {
  AdminUnit,
  Fragments,
  LineFeature,
  Release,
  TileIndex,
} from '../core/release/release';
import { settlementSlots } from './settlement-art';

const municipality = (code: string, tile: number, status?: AdminUnit['status']): AdminUnit => ({
  id: code,
  code,
  name: code,
  tile,
  status,
  parents: [],
  iso: 'AT',
  level: 'municipality',
  centroid: center(tile, 0),
});

function tiles(count: number, coords?: readonly (readonly [number, number])[]): TileIndex {
  const q = Int32Array.from({ length: count }, (_, i) => coords?.[i][0] ?? i);
  const r = Int32Array.from({ length: count }, (_, i) => coords?.[i][1] ?? 0);
  return {
    count,
    q,
    r,
    country: Array(count).fill('AT'),
    role: Array(count).fill('full'),
    byKey: new Map(Array.from(q, (value, i) => [tileKey(value, r[i]), i])),
  };
}

function fragments(owners: AdminUnit[]): Fragments {
  return {
    tile: owners.map((_, i) => i),
    unit: owners.map(({ id }) => id),
    areaShare: owners.map(() => 1),
    popWeight: owners.map(() => 1),
  };
}

function industrialColumns(built: number[], shares: number[]) {
  return {
    built,
    terrain: built.map(() => 'plains'),
    population: built.map(() => 25_000),
    builtArea: built.map(() => 1_000_000),
    industrialArea: shares.map((share) => 1_000_000 * share),
    production: built.map(() => 4),
  };
}

it('reserves curated and UNESCO sites for ordinary art even where special art qualifies', () => {
  const unit = municipality('00001', 3, 'market');
  const site = { id: 'landmark', tile: 0, name: { de: 'Turm', en: 'Tower' }, x: 0, y: 0 };
  const region: AdminUnit = { ...unit, id: 'region', code: 'AT121', level: 'nuts3' };
  unit.parents = [region.id];
  const release: Pick<Release, 'tiles' | 'units' | 'wonders' | 'unesco'> = {
    tiles: tiles(4),
    units: [unit, region],
    wonders: [
      {
        id: site.id,
        kind: 'curated',
        name: site.name,
        sources: [],
        sites: [{ ...site, municipalities: [unit.id] }],
      },
    ],
    unesco: new Map([[1, [{ ...site, qid: 'Q1', tile: 1 }]]]),
  };
  const { cells } = settlementSlots(
    release,
    fragments([unit, unit, unit, unit]),
    industrialColumns([0.24, 0.05, 0.24, 0.05], [0.65, 0.2, 0.65, 0.2]),
    [[], [], []],
  );
  expect(cells.get(0)).toBeNull();
  expect(cells.get(1)).toBeNull();
  expect(cells.get(2)).toMatch(/^factory-/);
  expect(cells.get(3)).toBe('vierkanthof-1');
});

it('protects statutory city anchors and dense housing while admitting mixed-use hotspots', () => {
  const city = municipality('50101', 0, 'statutory-city');
  const publishedLabel: MunicipalityLabel = {
    id: city.id,
    name: city.name,
    tile: 1,
    point: center(1, 0),
    population: 100_000,
    tier: 2,
    overview: true,
    regionWinner: true,
    districtWinner: true,
  };
  const owners = Array<AdminUnit>(8).fill(city);
  const { cells } = settlementSlots(
    { tiles: tiles(owners.length), units: [city] },
    fragments(owners),
    industrialColumns(
      [0.15, 0.04, 0.17, 0.2, 0.19, 0.09, 0.05, 0.4],
      [0.6, 0.6, 0.6, 0.49, 0.5, 0.51, 0.51, 0.51],
    ),
    [[], [], []],
    {
      labels: [publishedLabel],
      municipality: new Map(owners.map((unit, i) => [i, { unit }])),
    },
  );
  expect([...cells.keys()]).toEqual([3, 4, 5, 6]);
  for (const tile of [3, 4, 5, 6]) expect(cells.get(tile)).toMatch(/^factory-/);
});

it('protects the state capitals and older statutory cities and allows industry on town anchors', () => {
  const owners = [
    municipality('50101', 0, 'statutory-city'),
    municipality('80207', 1, 'town'),
    municipality('00002', 2, 'town'),
    municipality('90001', 3),
    municipality('00003', 4, 'market'),
  ];
  const { cells } = settlementSlots(
    { tiles: tiles(owners.length), units: owners },
    fragments(owners),
    industrialColumns(
      owners.map(() => 0.15),
      owners.map(() => 0.6),
    ),
    [[], [], []],
  );
  expect([...cells.keys()]).toEqual([2, 4]);
});

it('keeps a statutory city banner at its landmark core while drawing regional art next door', () => {
  const city = municipality('90001', 0, 'statutory-city');
  const region: AdminUnit = { ...city, id: 'region', code: 'AT130', level: 'nuts3' };
  city.parents = [region.id];
  const { cells, cityLabels } = settlementSlots(
    { tiles: tiles(2), units: [city, region], unesco: new Map([[0, []]]) },
    fragments([city, city]),
    industrialColumns([0.35, 0.4], [0, 0]),
    [[], [], []],
  );
  expect(cells.get(0)).toBeNull();
  expect(cells.get(1)).toMatch(/^gruenderzeit-/);
  expect(cityLabels.get(city.id)).toBe(0);
});

it('selects the voestalpine and Donawitz steelworks and both Schwechat refinery tiles', () => {
  const coords = [
    [605, 648],
    [628, 626],
    [637, 647],
    [638, 647],
  ] as const;
  const [voest, donawitz, refineryWest, refineryEast] = coords.map(([q, r]) => center(q, r));
  const steyregg = municipality('41624', 0, 'town');
  const leoben = municipality('61108', 1, 'town');
  const schwechat = municipality('30740', 2, 'town');
  const segment = ([x, y]: ReturnType<typeof center>, offset: number): LineFeature => ({
    class: 1,
    coords: [
      [x - 100, y + offset],
      [x + 100, y + offset],
    ],
  });
  const { cells } = settlementSlots(
    { tiles: tiles(coords.length, coords), units: [steyregg, leoben, schwechat] },
    fragments([steyregg, leoben, schwechat, schwechat]),
    {
      terrain: ['grassland', 'valley', 'plains', 'plains'],
      built: [0.11, 0.07, 0.16, 0.06],
      population: [6000, 9000, 6800, 1900],
      industrialArea: [1_355_682, 395_301, 1_325_147, 676_992],
      builtArea: [2_305_075, 1_547_000, 3_490_665, 1_368_807],
      production: [5, 4, 5, 4],
    },
    [
      [segment(voest, 1500), segment(refineryWest, 1000), segment(refineryEast, 1000)],
      coords.map(([q, r]) => segment(center(q, r), 500)),
      [segment(refineryWest, 600), segment(refineryEast, 600)],
    ],
  );
  expect([...cells.values()]).toEqual(['steel-2', 'steel-1', 'refinery-1', 'refinery-1']);
});

it('uses residential density and built share outside the protected city core', () => {
  const city = municipality('90001', 0, 'statutory-city');
  const region: AdminUnit = { ...city, id: 'region', code: 'AT130', level: 'nuts3' };
  city.parents = [region.id];
  const built = [0.35, 0.3, 0.23, 0.1, 0.09];
  const { cells } = settlementSlots(
    { tiles: tiles(built.length), units: [city, region] },
    fragments(built.map(() => city)),
    {
      ...industrialColumns(
        built,
        built.map(() => 0),
      ),
      density: [15850, 12089, 3852, 1024, 6500],
    },
  );
  expect(cells.get(0)).toMatch(/^gruenderzeit-/);
  expect(cells.get(1)).toMatch(/^gruenderzeit-/);
  expect(cells.get(2)).toBe('housing-estate-1');
  expect(cells.get(3)).toMatch(/^settlement-1-/);
  expect(cells.get(4)).toMatch(/^settlement-1-/);
});
