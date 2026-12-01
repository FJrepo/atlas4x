import type { Lens, Metric } from '../core/release/release';
import { classOf, deriveBreaks, isHatched, lensStyle, tileFill } from './lens-style';
import { diverging, fog, sequentialClass } from './palette';
import { DARK_THEME, LIGHT_THEME } from './map-theme';

const metric: Metric = {
  id: 'built.area',
  label: { de: 'Bebaute Fläche', en: 'Built-up area' },
  unit: 'm²',
  kind: 'extensive',
  comparability: 'EU',
  method: 'modelled',
  methodText: { de: 'Fiktiv', en: 'Fictional' },
  referencePeriod: '2026',
  sources: [],
  scale: { type: 'linear', breaks: [100, 200, 300] },
};
const lens: Lens = { id: 'built', metric: metric.id, label: metric.label, palette: 'sequential' };

describe('class breaks', () => {
  it.each([
    [-8, 0],
    [100, 0],
    [199.99, 0],
    [200, 1],
    [300, 2],
    [900, 2],
  ])('assigns %s to class %s using lower bounds', (value, index) => {
    expect(classOf(value, [100, 200, 300])).toBe(index);
    const style = lensStyle(metric, lens, [value]);
    expect(style.colorFor(value)).toBe(style.swatches[index].color);
    expect(style.swatches).toHaveLength(3);
  });

  it('exposes each interior break once and gives adjacent classes the same boundary', () => {
    const { ramp, swatches } = lensStyle(metric, lens, [100, 200, 300]);
    expect(ramp?.marks.map(({ en }) => en)).toEqual(['200', '300']);
    expect(swatches.map(({ range }) => [range?.lower?.en, range?.upper?.en])).toEqual([
      [undefined, '200'],
      ['200', '300'],
      ['300', undefined],
    ]);
  });

  it('derives six equal intervals or six quantiles without nulls', () => {
    const values = [60, 0, null, 3, 1, 4, 2];
    expect(deriveBreaks(values, false)).toEqual([0, 10, 20, 30, 40, 50]);
    expect(deriveBreaks(values, true)).toEqual([0, 1, 2, 3, 4, 60]);
    const style = lensStyle({ ...metric, scale: { type: 'quantile' } }, lens, values);
    expect(style.swatches).toHaveLength(6);
    expect(style.colorFor(60)).toBe(sequentialClass(5, 6));
  });

  it.each([true, false])('handles all-null and constant data (quantile = %s)', (quantile) => {
    expect(deriveBreaks([null, null], quantile)).toEqual([]);
    expect(deriveBreaks([4, null, 4], quantile)).toEqual([4]);
    const unclassified = { ...metric, scale: { type: quantile ? 'quantile' : 'linear' } } as const;
    expect(lensStyle(unclassified, lens, [null]).colorFor(null)).toBe('#d9d9d9');
    const single = lensStyle(unclassified, lens, [4, null, 4]);
    expect(single.swatches).toHaveLength(1);
    expect(single.ramp).toBeUndefined();
    expect(single.swatches[0].label.en).toBe('All values');
    expect(single.colorFor(4)).toBe('#21918c');
  });

  it('derives classes for per-person values even when the absolute metric has breaks', () => {
    const style = lensStyle({ ...metric }, { ...lens, perCapitaOf: 'pop.total' }, [0, 60]);
    expect(style.swatches).toHaveLength(6);
    expect(style.colorFor(60)).toBe(sequentialClass(5, 6));
  });
});

describe('lens fills', () => {
  it.each([DARK_THEME, LIGHT_THEME])(
    'uses the same bright high population swatch in $id',
    (theme) => {
      const style = lensStyle(
        { ...metric, id: 'pop.total' },
        { ...lens, metric: 'pop.total', id: 'population' },
        [0, 400],
        [],
        theme,
      );
      expect(style.colorFor(0)).toBe(theme.id === 'dark' ? '#440154' : '#472d7b');
      expect(style.colorFor(400)).toBe('#fde725');
      expect(style.swatches.at(-1)?.color).toBe('#fde725');
    },
  );
  it('centres temperature on its tile mean and clips the legend to its domain', () => {
    const id = 'climate.temperature';
    const style = lensStyle(
      { ...metric, id, unit: '°C' },
      { ...lens, metric: id, palette: 'diverging' },
      [4, 6, 10, 12, 13, null],
    );
    expect(style.colorFor(9)).toBe('#ebebeb');
    expect(style.colorFor(4)).toBe('#00386a');
    expect(style.colorFor(13)).toBe('#932c21');
    expect(style.ramp?.marks.map((mark) => mark.en)).toEqual(['4', '9 mean', '13']);
    expect(style.ramp?.positions?.[1]).toBeCloseTo((100 * 5) / 9);
  });

  it('centres diverging fills on zero and uses the same colours in the legend', () => {
    const style = lensStyle(metric, { ...lens, palette: 'diverging' }, [-100, 0, 300]);
    expect(style.colorFor(-150)).toBe(diverging(-0.5));
    expect(style.colorFor(0)).toBe(diverging(0));
    expect(style.ramp?.marks.map(({ en }) => en)).toEqual(['-300', '-150', '0', '150', '300']);
    expect(style.ramp?.gradient).toContain(diverging(0));
    expect(style.colorFor(600)).toBe(diverging(1));
    expect(style.swatches.map(({ color }) => color)).toEqual(
      [-300, -150, 0, 150, 300].map((value) => style.colorFor(value)),
    );
  });

  it('uses the categorical colour, a magenta fallback and the fog transform', () => {
    const color = '#5e8c61';
    const category = { code: 'valley', label: { de: 'Tal', en: 'Valley' }, color };
    const style = lensStyle(
      { ...metric, scale: { type: 'categorical', categories: [category] } },
      { ...lens, palette: 'categorical' },
      ['valley', 'unknown', null],
    );
    expect(style.colorFor('valley')).toBe(style.swatches[0].color);
    expect(style.colorFor('unknown')).toBe('#ff00ff');
    expect(tileFill(style, 'valley', undefined, true)).toBe(fog(color));
    expect(style.fogColor).toBe(fog(color));
  });

  it('orders the terrain legend without changing catalogue colours', () => {
    const categories = [
      'water',
      'glacier',
      'valley',
      'mountains',
      'hills',
      'plains',
      'grassland',
      'future',
    ].map((code, i) => ({ code, label: { de: code, en: code }, color: `#00000${i}` }));
    const style = lensStyle(
      { ...metric, id: 'terrain.class', scale: { type: 'categorical', categories } },
      { ...lens, palette: 'categorical' },
      [],
    );
    expect(style.swatches.map(({ label }) => label.en)).toEqual([
      'plains',
      'grassland',
      'hills',
      'valley',
      'mountains',
      'glacier',
      'water',
      'future',
    ]);
    expect(categories.every(({ code, color }) => style.colorFor(code) === color)).toBe(true);
  });

  it('uses the dominant fog category for the passability neighbour swatch', () => {
    const categories = [
      { code: 'yes', color: '#5aae61', label: { en: 'Passable', de: 'Passierbar' } },
      { code: 'no', color: '#a85438', label: { en: 'Impassable', de: 'Unpassierbar' } },
    ];
    const style = lensStyle(
      { ...metric, scale: { type: 'categorical', categories } },
      { ...lens, palette: 'categorical' },
      ['no', 'no', 'no', 'yes', 'yes'],
      [false, false, true, true, true],
    );
    expect(style.fogColor).toBe(tileFill(style, 'yes', undefined, true));
  });

  it('hatches no-value fills and keeps outside coverage plain', () => {
    const style = lensStyle(metric, lens, [null]);
    expect(tileFill(style, null, 'missing', true)).toBe('#d9d9d9');
    expect(tileFill(style, null, 'outside', true)).toBe('#efefef');
    expect(isHatched(null)).toBe(true);
    expect(isHatched(null, 'suppressed')).toBe(true);
    expect(isHatched(null, 'outside')).toBe(false);
    expect(isHatched(0)).toBe(false);
  });
});
