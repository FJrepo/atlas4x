import type { LakePolygon } from '../core/release/lake-shapes';
import { waterSpans } from './lake-water';
import { riverWidthFactor } from './river-style';

it('keeps reflections and candidate lake anchors off islands', () => {
  const polygon: LakePolygon = [
    [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
      [0, 0],
    ],
    [
      [20, 20],
      [20, 80],
      [40, 80],
      [40, 20],
      [20, 20],
    ],
  ];
  expect(waterSpans(polygon, 50)).toEqual([
    [0, 20],
    [40, 100],
  ]);
  expect(waterSpans(polygon, 5)).toEqual([[0, 100]]);
});

it('widens named main river reaches without promoting side channels', () => {
  expect(riverWidthFactor('Donau / Dunaj')).toBe(2);
  for (const name of ['Drau - Drava', 'Mur', 'Mura', 'En', 'Enns', 'Inn', 'Salzach'])
    expect(riverWidthFactor(name)).toBe(1.35);
  for (const name of [null, 'Donaukanal', 'Donau Altarm', 'Kleine Drau'])
    expect(riverWidthFactor(name)).toBe(1);
});
