import type { Graphics } from 'pixi.js';
import { CROSSING_PAINT } from './route-style';
import type { TileIndex } from '../core/release/release';
import type { MapCamera } from './map-renderer';
import { PixiMapOverlays } from './pixi-map-overlays';

const tiles: TileIndex = {
  count: 3,
  q: Int32Array.of(0, 1, 2),
  r: Int32Array.of(0, 0, 0),
  country: ['AT', 'AT', 'DE'],
  role: ['full', 'full', 'fog'],
  byKey: new Map([
    ['0_0', 0],
    ['1_0', 1],
    ['2_0', 2],
  ]),
};

it('draws interior and split fog-boundary segments and dots from the installed tile mask', () => {
  const camera = { getView: () => ({ zoom: 30 }) } as MapCamera;
  const overlays = new PixiMapOverlays(camera, vi.fn());
  overlays.setTiles(tiles, [false, false, true]);
  overlays.setCrossings(
    [0, 1].flatMap((tile) => [
      { tile, dir: 'E' as const, road: true, rail: false, tunnel: false },
      { tile, dir: 'E' as const, road: false, rail: true, tunnel: true },
    ]),
  );
  overlays.setCorridorsVisible(true);

  const graphics = overlays.corridorClip.children[0] as Graphics;
  const paths = (kind: 'stroke' | 'fill', alpha: number, action: 'moveTo' | 'lineTo' | 'circle') =>
    graphics.context.instructions.flatMap((entry) => {
      if (
        entry.action !== kind ||
        entry.data.style.alpha !== alpha ||
        entry.data.style.color !== CROSSING_PAINT[kind === 'stroke' ? 'road' : 'rail']
      )
        return [];
      return entry.data.path.instructions
        .filter((step) => step.action === action)
        .map(({ data }) => Number(data[0].toFixed(4)));
    });
  expect(paths('stroke', 1, 'moveTo')).toEqual([0.27, 1.27]);
  expect(paths('stroke', 1, 'lineTo')).toEqual([0.73, 1.5]);
  expect(paths('stroke', 0.45, 'moveTo')).toEqual([1.5]);
  expect(paths('stroke', 0.45, 'lineTo')).toEqual([1.73]);
  expect(paths('fill', 1, 'circle')).toEqual([0.27, 0.385, 0.5, 0.615, 0.73, 1.27, 1.385, 1.5]);
  expect(paths('fill', 0.45, 'circle')).toEqual([1.615, 1.73]);
});

it.each([false, true])(
  'highlights a clamped wonder for one second (reduced motion: %s)',
  (reducedMotion) => {
    const camera = { getView: () => ({ zoom: 64 }) } as MapCamera;
    const overlays = new PixiMapOverlays(camera, vi.fn());
    overlays.setTiles(tiles, [false, false, true]);
    overlays.setSelection(0);
    const emphasis = overlays.selection.children[0];
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      overlays.pulseClampedSelection(0);
      expect(emphasis.visible).toBe(true);
      const initialOpacity = emphasis.alpha;
      expect(initialOpacity).toBeGreaterThan(0);
      now.mockReturnValue(500);
      overlays.fadeSelection(reducedMotion);
      expect(emphasis.visible).toBe(true);
      if (reducedMotion) expect(emphasis.alpha).toBe(initialOpacity);
      else expect(emphasis.alpha).toBeLessThan(initialOpacity);
      now.mockReturnValue(1000);
      overlays.fadeSelection(reducedMotion);
      expect(emphasis.visible).toBe(false);
      expect(overlays.selection.visible).toBe(true);
    } finally {
      now.mockRestore();
    }
  },
);
