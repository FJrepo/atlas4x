import { DARK_THEME, LIGHT_THEME, luminance } from '../map/map-theme';
import { totalClass, totalLensStyle, totalRamp, yieldLensStyle, yieldRamp } from './yield-style';
import { YIELD_ICONS } from './yield-icons';
import { TOTAL_BREAKS, YIELDS } from './yields';

describe('yield fills', () => {
  it.each(YIELDS)(
    '%s has six distinct steps that brighten on the night map and darken on the light map',
    (name) => {
      for (const theme of [LIGHT_THEME, DARK_THEME]) {
        const ramp = yieldRamp(name, theme);
        expect(new Set(ramp).size).toBe(6);
        const steps = ramp.map(luminance);
        for (let index = 1; index < steps.length; index++) {
          if (theme.id === 'dark') expect(steps[index]).toBeGreaterThan(steps[index - 1]);
          else expect(steps[index]).toBeLessThan(steps[index - 1]);
        }
        // Zero pips stays distinct from the no-data and outside fills.
        expect(ramp).not.toContain(theme.noValue);
        expect(ramp).not.toContain(theme.outside);
      }
    },
  );

  it('colours tiles by pips and keeps the status fills', () => {
    const style = yieldLensStyle('gold', DARK_THEME);
    const ramp = yieldRamp('gold', DARK_THEME);
    expect(style.colorFor(0)).toBe(ramp[0]);
    expect(style.colorFor(5)).toBe(ramp[5]);
    expect(style.colorFor(null, 'outside')).toBe(DARK_THEME.outside);
    expect(style.colorFor(null, 'missing')).toBe(DARK_THEME.noValue);
    expect(style.swatches.map(({ label }) => label.en)).toEqual(['0', '1', '2', '3', '4', '5']);
    const labelled = yieldLensStyle(
      'gold',
      DARK_THEME,
      ['a', 'b', 'c', 'd', 'e', 'f'].map((text) => ({ de: text, en: text })),
    );
    expect(labelled.swatches[5].label.de).toBe('f');
  });

  it('classes the total view by its fixed bounds', () => {
    expect([0, 2, 3, 5, 6, 9, 10, 13, 14, 19, 20, 30].map(totalClass)).toEqual([
      0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5,
    ]);
    const style = totalLensStyle(LIGHT_THEME);
    expect(style.swatches.map(({ label }) => label.en)).toEqual([
      '0–2',
      '3–5',
      '6–9',
      '10–13',
      '14–19',
      '≥ 20',
    ]);
    expect(style.colorFor(25)).toBe(totalRamp(LIGHT_THEME)[TOTAL_BREAKS.length - 1]);
  });

  it('gives each yield its own token colour', () => {
    expect(new Set(YIELDS.map((name) => YIELD_ICONS[name].disc)).size).toBe(YIELDS.length);
  });
});
