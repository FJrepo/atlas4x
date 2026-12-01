import { Graphics, Mesh } from 'pixi.js';
import { expect, it } from 'vitest';
import { vertices } from '../core/grid/grid';
import { indexedGeometry } from './indexed-geometry';
import { TileLineClip } from './tile-line-clip';
import { mapPoint } from './viewport-camera';

it('clips corridor graphics to the exact tile geometry, including holes in its extent', () => {
  // Two cells on either side of a missing cell. A bounding-box mask would fill the gap.
  const positions = new Float32Array(
    [0, 2].flatMap((q) => vertices(q, 0).flatMap(([x, y]) => mapPoint(x, y))),
  );
  const firstHex = [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5];
  const geometry = indexedGeometry(
    positions,
    Uint32Array.from([...firstHex, ...firstHex.map((index) => index + 6)]),
  );
  const clip = new TileLineClip();
  const corridors = clip.addChild(new Graphics());
  clip.setCoverage(geometry);
  const mask = clip.mask;
  expect(mask).toBeInstanceOf(Mesh);
  if (!(mask instanceof Mesh)) throw new Error('Expected a mesh stencil');
  expect(mask.geometry).toBe(geometry);
  expect(mask.includeInBuild).toBe(false);
  expect(corridors.parent).toBe(clip);
  for (const x of [0.45, 1.55]) expect(mask.containsPoint({ x, y: 0 })).toBe(true);
  for (const x of [-0.51, 0.51, 1, 1.49, 2.51]) {
    expect(mask.containsPoint({ x, y: 0 })).toBe(false);
  }
  clip.setCoverage();
  expect(mask.destroyed).toBe(true);
  expect(geometry.getBuffer('aPosition').data).toBe(positions);
  clip.destroy();
  geometry.destroy(true);
});
