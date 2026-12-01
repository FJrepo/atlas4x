import { expect, it } from 'vitest';
import type { LineLayerId } from '../core/release/line-files';
import { BANNER_MIN_HEX_PX, CHIP_MIN_HEX_PX } from './label-banner';
import { legendSigns } from './legend-signs';
import { ART_MIN_ZOOM } from './terrain-detail';

const base = {
  places: true,
  chips: false,
  wonders: true,
  parks: true,
  lines: new Set<LineLayerId>(['borders-country', 'rivers', 'roads-major', 'rail']),
  routes: [],
  transport: true,
  states: false,
  corridors: false,
  unesco: false,
  lakes: false,
} satisfies Parameters<typeof legendSigns>[1];

it('adds population at the banner threshold and hints only about available detail', () => {
  expect(legendSigns(BANNER_MIN_HEX_PX - 0.01, base, true)).toEqual({
    base: ['place', 'wonder', 'park', 'river', 'border'],
    optional: [],
    hints: ['legendZoomPopulation', 'legendZoomRoads', 'legendZoomRail', 'legendZoomArt'],
  });
  expect(legendSigns(BANNER_MIN_HEX_PX, base, true).base).toContain('population');
  expect(legendSigns(2, { ...base, places: false, lines: new Set() }, false).hints).toEqual([]);
});

it('uses drawn route signals and switches from overview signs to Terrain art at 18 px', () => {
  const withRail = { ...base, routes: ['rail'] } as const;
  expect(legendSigns(ART_MIN_ZOOM - 0.01, withRail, true).base).toEqual([
    'place',
    'population',
    'wonder',
    'park',
    'rail',
    'river',
    'border',
  ]);
  expect(legendSigns(ART_MIN_ZOOM, withRail, true).base).toEqual([
    'place',
    'population',
    'wonder',
    'rail',
    'river',
    'trees',
    'houses',
  ]);
  expect(legendSigns(ART_MIN_ZOOM, withRail, false).base).toEqual([
    'place',
    'population',
    'wonder',
    'rail',
    'river',
  ]);
});

it('shows the highway swatch at overview and hides the rail hint when transport is off', () => {
  expect(legendSigns(10, { ...base, routes: ['highway'] }, true).base).toContain('highway');
  const off = legendSigns(10, { ...base, transport: false }, true);
  expect(off.base).not.toContain('highway');
  expect(off.hints).toContain('legendZoomRoads');
  expect(off.hints).not.toContain('legendZoomRail');
});

it('keeps the three transport signs in reading order and lists enabled optional signs separately', () => {
  const detail = {
    ...base,
    routes: ['highway', 'road', 'rail'],
    chips: true,
    states: true,
    corridors: true,
    unesco: true,
    lakes: true,
  } as const;
  expect(legendSigns(CHIP_MIN_HEX_PX, detail, true)).toEqual({
    base: [
      'population',
      'jobs',
      'tertiary',
      'wonder',
      'highway',
      'road',
      'rail',
      'trees',
      'houses',
    ],
    optional: ['states', 'roadCorridor', 'railCorridor', 'tunnel', 'unesco', 'lake'],
    hints: [],
  });
  expect(
    legendSigns(CHIP_MIN_HEX_PX, { ...detail, wonders: false, parks: false }, true).base[0],
  ).toBe('place');
});
