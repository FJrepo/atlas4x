import { decodeLineLayer, type LineLayerId } from '../core/release/line-files';
import type { Bbox } from '../core/grid/grid';
import type { LineFeature } from '../core/release/release';
import { clipLineGeometry, LineCoverage } from './line-clip';
import { lineFeaturesInWindow, lineGeometry, residentLineBytes } from './line-geometry';
import { HIGHWAY_WIDTH, highwayClass } from './route-style';
import { barrierSegments } from './overlap-geometry';
import { riverWidthFactor } from './river-style';
import { routeShieldAnchors } from './route-shield-layout';

type Request =
  | { coverage: { q: Int32Array; r: Int32Array } }
  | {
      layer: LineLayerId;
      path: string;
      bytes: ArrayBuffer;
      width: number;
      budget?: number;
      window?: Bbox;
      highwaysOnly?: boolean;
    };

let coverage: LineCoverage | undefined;

addEventListener('message', ({ data }: MessageEvent<Request>) => {
  if ('coverage' in data) {
    coverage = new LineCoverage(data.coverage.q, data.coverage.r);
    return;
  }
  try {
    if (!coverage) throw new Error('Tile coverage is missing');
    const tiles = coverage;
    const { layer, path, bytes, width } = data;
    let remaining = (data.budget ?? Infinity) - bytes.byteLength;
    const groups = new Map<number, LineFeature[]>();
    for (const feature of decodeLineLayer(bytes, layer, path).features) {
      if (data.highwaysOnly && !highwayClass(layer, feature.class)) continue;
      const factor = layer === 'rivers' ? riverWidthFactor(feature.name) : 1;
      const key = highwayClass(layer, feature.class)
        ? HIGHWAY_WIDTH[feature.class === 1 ? 1 : 2].hex
        : (width * factor) / Math.sqrt(feature.class);
      const group = groups.get(key);
      if (group) group.push(feature);
      else groups.set(key, [feature]);
    }
    const meshes = [...groups]
      .sort(([a], [b]) => a - b)
      .map(([strokeWidth, features]) => {
        const importance = features[0].class;
        const highway = highwayClass(layer, importance);
        const inWindow = data.window
          ? lineFeaturesInWindow(features, data.window, strokeWidth)
          : features;
        const detail = path.startsWith('lines/') || path.includes('/detail/');
        const keepBarriers = detail && (layer === 'rivers' || highway);
        const retained = highway || keepBarriers ? [...inWindow] : undefined;
        const visible = retained ?? inWindow;
        // Adjustable strokes clip at their final screen width against the tile mask on the GPU.
        const adjustable =
          layer === 'borders-municipality' ||
          layer === 'borders-country' ||
          layer === 'roads-major' ||
          layer === 'rivers';
        const geometry = lineGeometry(visible, strokeWidth, remaining, adjustable);
        const mesh = adjustable
          ? geometry
          : clipLineGeometry(
              geometry,
              tiles,
              remaining - geometry.positions.buffer.byteLength - geometry.indices.buffer.byteLength,
            );
        if (mesh.indices.length) remaining -= residentLineBytes(mesh);
        const barriers =
          keepBarriers && retained && mesh.indices.length
            ? barrierSegments(retained, remaining)
            : undefined;
        remaining -= barriers?.byteLength ?? 0;
        if (remaining < 0) throw new RangeError('Line staging budget');
        const shields = highway && mesh.indices.length ? routeShieldAnchors(visible) : undefined;
        return { ...mesh, strokeWidth, importance, shields, barriers };
      })
      .filter(({ indices }) => indices.length);
    postMessage(
      { meshes },
      {
        transfer: meshes.flatMap(({ positions, stroke, indices, barriers }) => [
          positions.buffer,
          indices.buffer,
          ...(stroke ? [stroke.buffer] : []),
          ...(barriers ? [barriers.buffer] : []),
        ]),
      },
    );
  } catch (error) {
    postMessage({ overBudget: error instanceof RangeError });
  }
});
