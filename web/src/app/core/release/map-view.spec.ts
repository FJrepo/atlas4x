import { GRID_ID, WIDTH } from '../grid/grid';
import { readMapView } from './map-view';
import type { Manifest } from './release';

it('includes unknown line layers in the bounds without exposing them to the renderer', () => {
  const places = 'view/places.json';
  const river = 'view/lines/detail/rivers/0_0.json';
  const unknown = 'view/lines/regional/future-layer/-1_2.json';
  const manifest = {
    grid: {
      id: GRID_ID,
      crs: 'EPSG:3035',
      orientation: 'pointy-top',
      originX: 0,
      originY: 0,
      widthMeters: WIDTH,
    },
    files: { [places]: 'sha256:places', [river]: 'sha256:river', [unknown]: 'sha256:unknown' },
    sizes: { [places]: 100, [river]: 100, [unknown]: 100 },
    extensions: {
      mapView: {
        grid: GRID_ID,
        places,
        lines: {
          scheme: 'offset-rect-v1',
          chunkSize: 32,
          bounds: [-1, 0, 0, 2],
          levels: { regional: { 'future-layer': ['-1_2'] }, detail: { rivers: ['0_0'] } },
        },
      },
    },
  } as unknown as Manifest;
  const { chunks } = readMapView(manifest)!;
  expect(chunks.regional.size).toBe(0);
  expect(chunks.detail.get('rivers')).toMatchObject([{ path: river, bytes: 100 }]);
});
