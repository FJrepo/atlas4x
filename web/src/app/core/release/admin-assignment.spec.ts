import type { AdminUnit, Manifest } from './release';
import { assignTiles } from './admin-assignment';

const unit = (
  id: string,
  level: AdminUnit['level'],
  parents: string[] = [],
  iso = 'AT',
): AdminUnit => ({
  id,
  iso,
  level,
  code: id,
  name: id,
  parents,
  centroid: [0, 0],
  tile: null,
});

const units = [
  unit('AT', 'country'),
  unit('S:a', 'state', ['AT']),
  unit('S:b', 'state', ['AT']),
  unit('D:a1', 'district', ['S:a']),
  unit('D:b1', 'district', ['S:b']),
  unit('M:a1', 'municipality', ['D:a1']),
  unit('M:a2', 'municipality', ['D:a1']),
  unit('M:b1', 'municipality', ['D:b1']),
  unit('CH', 'country', [], 'CH'),
  unit('S:ch', 'state', ['CH'], 'CH'),
  unit('M:ch', 'municipality', ['S:ch'], 'CH'),
];
const countries: Manifest['countries'] = [
  { iso: 'AT', role: 'full' },
  { iso: 'CH', role: 'fog' },
];

describe('tile → state assignment (AdminArea.assign)', () => {
  it('gives each tile to the state with the largest summed area share', () => {
    const fragments = {
      tile: [0, 0, 0, 1, 1, 2, 3],
      unit: ['M:a1', 'M:a2', 'M:b1', 'M:a1', 'M:b1', 'M:ch', 'M:b1'],
      // tile 0: state a = 0.2 + 0.25 = 0.45 beats state b = 0.4
      areaShare: [0.2, 0.25, 0.4, 0.3, 0.7, 1, 0.1],
    };
    expect(assignTiles(5, units, fragments, countries, 'state')).toEqual([
      'S:a',
      'S:b',
      null, // fog-country units do not compete
      'S:b',
      null, // no fragment at all
    ]);
  });

  it('resolves districts with the same rule and breaks ties by the lower ID', () => {
    const fragments = { tile: [0, 0], unit: ['M:b1', 'M:a1'], areaShare: [0.5, 0.5] };
    expect(assignTiles(1, units, fragments, countries, 'state')).toEqual(['S:a']);
    expect(assignTiles(1, units, fragments, countries, 'district')).toEqual(['D:a1']);
  });

  it('ignores zero shares, invalid tiles and missing fragments', () => {
    const fragments = { tile: [0, 7, -1], unit: ['M:a1', 'M:a1', 'M:b1'], areaShare: [0, 1, 1] };
    expect(assignTiles(2, units, fragments, countries, 'state')).toEqual([null, null]);
    expect(assignTiles(2, units, undefined, countries, 'state')).toEqual([null, null]);
  });
});
