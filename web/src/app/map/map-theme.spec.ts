import { contrast, DARK_THEME, LIGHT_THEME, luminance, mapTheme, nightFog } from './map-theme';
import { hexColor, rgb, sequentialClass } from './palette';
import { STATE_COLORS, bandWidth, stateEdges } from './state-borders';

const TERRAIN = ['#3b78b8', '#74c7ec', '#8a6a55', '#c9a464', '#3f9a4c', '#e6dd8c', '#a7d17c'];
const RAMP = Array.from({ length: 6 }, (_, index) => sequentialClass(index, 6));

describe('night atlas palette', () => {
  it('keeps the light outside colour and blends valid neighbour fills into the lattice', () => {
    expect(mapTheme('light')).toBe(LIGHT_THEME);
    expect(LIGHT_THEME.fog('#e6dd8c')).toBe('#e2e2de');
    expect(LIGHT_THEME.outside).toBe('#efefef');
  });

  it('fogs value colours into a dark band above outside and the background', () => {
    for (const color of [...TERRAIN, ...RAMP, '#ffffff', '#000000']) {
      const fogged = luminance(nightFog(color));
      expect(fogged).toBeGreaterThan(luminance(DARK_THEME.outside));
      expect(fogged).toBeGreaterThan(luminance(DARK_THEME.background));
      // clearly secondary to the full-colour light classes
      expect(Math.max(...rgb(nightFog(color)))).toBeLessThanOrEqual(140);
    }
    expect(nightFog('#e6dd8c')).toBe('#384451');
  });

  it('keeps outside tiles darker than the background', () => {
    expect(luminance(DARK_THEME.outside)).toBeLessThan(luminance(DARK_THEME.background));
  });

  it('keeps the night lattice close to a representative fog tile', () => {
    const [r, g, b] = DARK_THEME.lattice(DARK_THEME.outside).map(Math.round);
    const lattice = luminance(hexColor(r, g, b));
    expect(lattice).toBeGreaterThan(luminance(DARK_THEME.outside));
    expect(Math.abs(lattice - luminance(nightFog('#8a6a55')))).toBeLessThan(0.015);
  });

  it('makes the upper population classes distinctly brighter in the night atlas', () => {
    const ramp = RAMP;
    for (let i = 1; i < ramp.length; i++)
      expect(luminance(ramp[i])).toBeGreaterThan(luminance(ramp[i - 1]));
    expect(contrast(ramp.at(-1)!, nightFog(ramp.at(-1)!))).toBeGreaterThan(6);
  });

  it('keeps label ink legible on its halo and banner text on its badge', () => {
    for (const theme of [LIGHT_THEME, DARK_THEME]) {
      expect(contrast(theme.labelInk, theme.labelHalo)).toBeGreaterThanOrEqual(7);
      expect(contrast(theme.badgeInk, theme.badgeFill)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('separates the darkest ramp class and every state colour from the night outside fill', () => {
    // The tile outline and the country border separate the classes; the fill alone must not vanish.
    expect(contrast(RAMP[0], DARK_THEME.outside)).toBeGreaterThan(1);
    for (const color of STATE_COLORS) {
      expect(contrast(color, DARK_THEME.outside)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('state borders', () => {
  // A row of four tiles: two of state a, one of b, one without a state.
  const q = Int32Array.from([0, 1, 2, 3]);
  const r = Int32Array.from([0, 0, 0, 0]);
  const byKey = new Map(['0_0', '1_0', '2_0', '3_0'].map((key, index) => [key, index]));

  it('draws a band on every edge where the state changes, once per side', () => {
    const { edges, states } = stateEdges({ q, r, byKey }, ['a', 'a', 'b', null]);
    expect(states).toEqual(['a', 'b']);
    const east = (tile: number) => edges.some((edge) => edge.tile === tile && edge.direction === 0);
    expect(east(0)).toBe(false); // a | a
    expect(east(1)).toBe(true); // a | b
    expect(east(2)).toBe(true); // b | no state
    expect(edges.filter(({ tile }) => tile === 3)).toEqual([]);
    // tile 2 (state b) borders a, a missing tile and tiles outside the release on every side
    expect(edges.filter(({ tile }) => tile === 2)).toHaveLength(6);
  });

  it('caps a shared state boundary (both bands) at 3.5 CSS pixels', () => {
    expect(2 * bandWidth(10) * 10).toBeCloseTo(2);
    expect(2 * bandWidth(50) * 50).toBeCloseTo(3.5);
    expect(2 * bandWidth(240) * 240).toBeCloseTo(3.5);
  });
});
