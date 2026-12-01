import {
  diverging,
  fog,
  mapClassBreaks,
  OUTSIDE,
  rgb,
  sequentialClass,
  temperatureColor,
} from './palette';
import { classOf } from './lens-style';

describe('atlas render palette parity', () => {
  it.each(
    ['#440154', '#404385', '#2a788e', '#27a882', '#7ed14e', '#fde725'].map(
      (color, index) => [index, color] as const,
    ),
  )('uses sequential class %s of 6', (index, color) => {
    expect(sequentialClass(index, 6)).toBe(color);
  });

  it('matches the light CLI renderer for every Population bin', () => {
    expect(
      Array.from({ length: 6 }, (_, index) => sequentialClass(index, 6, 'pop.total', true)),
    ).toEqual(['#472d7b', '#355f8c', '#238b8c', '#33b37a', '#8dd444', '#fde725']);
  });

  it('matches the CLI break points and eight colours for Austrian Population', () => {
    const published = [0, 93, 490, 1_000, 1_800, 3_400];
    const breaks = mapClassBreaks('pop.total', published);
    expect(breaks).toEqual([0, 93, 490, 1_000, 1_800, 3_400, 10_000, 120_000]);
    expect([9_999.9, 10_000, 119_999.9, 120_000].map((value) => classOf(value, breaks))).toEqual([
      5, 6, 6, 7,
    ]);
    expect(
      breaks.map((_, index) => sequentialClass(index, breaks.length, 'pop.total', true)),
    ).toEqual([
      '#472d7b',
      '#3b528b',
      '#2c728e',
      '#21918c',
      '#28ae80',
      '#5ec962',
      '#addc30',
      '#fde725',
    ]);
    expect(mapClassBreaks('workplace.total', published)).toBe(published);
    expect(mapClassBreaks('pop.total', [0, 1_200, 5_000])).toEqual([0, 1_200, 5_000]);
  });

  it.each([
    ['workplace.total', '#442504', '#ffee9d'],
    ['education.tertiary', '#470c47', '#ffddde'],
    ['climate.precipitation', '#082470', '#b5e9ff'],
    ['protected.nationalpark', '#003823', '#d8f899'],
    ['climate.sunshine', '#580016', '#fee4d3'],
    ['unemployment.ams', '#3f271c', '#fae7c8'],
    ['heritage.monuments', '#281a65', '#f4dcfe'],
  ])('uses the metric family for %s', (metric, low, high) => {
    expect(sequentialClass(0, 6, metric)).toBe(low);
    expect(sequentialClass(5, 6, metric)).toBe(high);
  });

  it('has a neutral centre for temperature', () => {
    expect([temperatureColor(-1), temperatureColor(0), temperatureColor(0.8)]).toEqual([
      '#00386a',
      '#ebebeb',
      '#932c21',
    ]);
  });

  it.each([
    [-1, '#053061'],
    [-0.5, '#6bacd1'],
    [0, '#f7f7f7'],
    [0.25, '#fbceb6'],
    [1, '#67001f'],
  ])('interpolates diverging(%s)', (value, color) => {
    expect(diverging(value)).toBe(color);
  });

  it.each([
    ['#ff0000', '#a36e6e'],
    ['#5e8c61', '#939d94'],
    ['#7a6e7d', '#979497'],
    ['#e6dd8c', '#d4d2c1'],
  ])('applies fog to %s', (input, output) => {
    expect(fog(input)).toBe(output);
  });

  it('keeps fogged colours darker than outside and the map background', () => {
    for (const color of ['#ffffff', '#e6dd8c', '#74c7ec', '#000000']) {
      const channels = rgb(fog(color));
      expect(Math.max(...channels)).toBeLessThanOrEqual(233);
      expect(Math.min(...channels)).toBeGreaterThanOrEqual(80);
      expect(Math.max(...channels)).toBeLessThan(rgb(OUTSIDE)[0]);
    }
  });

  it('clamps ramp inputs and treats NaN as zero in the ramp', () => {
    expect(sequentialClass(-1, 2)).toBe(sequentialClass(0, 2));
    expect(sequentialClass(Infinity, 2)).toBe(sequentialClass(1, 2));
    expect(sequentialClass(NaN, 2)).toBe(sequentialClass(0, 2));
    expect(diverging(-2)).toBe(diverging(-1));
    expect(diverging(Infinity)).toBe(diverging(1));
    expect(diverging(NaN)).toBe(diverging(-1));
  });
});
