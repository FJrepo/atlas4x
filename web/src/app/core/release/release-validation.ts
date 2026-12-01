import { GRID_ID, WIDTH, isInt32, tileKey } from '../grid/grid';
import { ReleaseError, requireValid } from './release-error';
import type {
  AdminUnit,
  Corridor,
  Crossing,
  Fragments,
  Manifest,
  Metric,
  TileIndex,
  TileRole,
} from './release';

export function validReferencePeriods(periods: Metric['referencePeriodByArea']): boolean {
  return (
    periods === undefined ||
    (Array.isArray(periods) &&
      periods.length > 0 &&
      periods.every(
        (area) =>
          (area?.scope === 'full' || area?.scope === 'fog') &&
          typeof area.iso === 'string' &&
          /^[A-Z]{2}$/.test(area.iso) &&
          typeof area.date === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(area.date) &&
          new Date(area.date).toJSON()?.slice(0, 10) === area.date,
      ))
  );
}

export type EdgeColumns<Row> = { [Key in keyof Row]: Row[Key][] };

function edgeCount(
  raw: EdgeColumns<Crossing | Corridor>,
  columns: readonly unknown[],
  tileCount: number,
  path: string,
): number {
  requireValid(
    Array.isArray(raw?.tile) &&
      columns.every((column) => Array.isArray(column) && column.length === raw.tile.length),
    path,
  );
  requireValid(
    raw.tile.every((tile) => Number.isInteger(tile) && tile >= 0 && tile < tileCount) &&
      raw.dir.every((dir) => dir === 'E' || dir === 'NE' || dir === 'NW'),
    path,
  );
  return raw.tile.length;
}

export function readCrossings(
  raw: EdgeColumns<Crossing>,
  tileCount: number,
  path: string,
): Crossing[] {
  const count = edgeCount(
    raw,
    [raw?.dir, raw?.road, raw?.rail, raw?.tunnel, raw?.bridge, raw?.count],
    tileCount,
    path,
  );
  requireValid(
    raw.road.every((road) => road === null || typeof road === 'string') &&
      [raw.rail, raw.tunnel, raw.bridge].every((column) =>
        column.every((flag) => typeof flag === 'boolean'),
      ) &&
      raw.count.every((value) => Number.isSafeInteger(value) && value >= 0),
    path,
  );
  return Array.from({ length: count }, (_, i) => ({
    tile: raw.tile[i],
    dir: raw.dir[i],
    road: raw.road[i],
    rail: raw.rail[i],
    tunnel: raw.tunnel[i],
    bridge: raw.bridge[i],
    count: raw.count[i],
  }));
}

export function readCorridors(
  raw: EdgeColumns<Corridor>,
  tileCount: number,
  path: string,
): Corridor[] {
  const count = edgeCount(raw, [raw?.dir, raw?.kind, raw?.cost], tileCount, path);
  requireValid(
    raw.kind.every((kind) => kind === 'road' || kind === 'rail' || kind === 'road+rail') &&
      raw.cost.every((cost) => Number.isFinite(cost) && cost >= 1),
    `${path} (corridor kind must be road, rail or road+rail and cost must be at least 1)`,
  );
  const keys = raw.tile.map((tile, i) => `${tile}/${raw.dir[i]}`);
  requireValid(new Set(keys).size === count, `${path} (duplicate corridor)`);
  return Array.from({ length: count }, (_, i) => ({
    tile: raw.tile[i],
    dir: raw.dir[i],
    kind: raw.kind[i],
    cost: raw.cost[i],
  }));
}

export function validateManifest(raw: Manifest, releaseId: string): void {
  const version = raw?.formatVersion;
  if (version !== 1) throw new ReleaseError('version', String(version ?? '?'));
  const grid = raw.grid;
  if (
    grid?.id !== GRID_ID ||
    grid.crs !== 'EPSG:3035' ||
    grid.orientation !== 'pointy' ||
    grid.widthMeters !== WIDTH ||
    grid.originX !== 0 ||
    grid.originY !== 0
  ) {
    throw new ReleaseError('grid', grid?.id ?? '?');
  }
  const { bbox } = raw;
  requireValid(
    raw.releaseId === releaseId &&
      raw.title &&
      typeof raw.files === 'object' &&
      raw.files &&
      !Array.isArray(raw.files) &&
      Object.entries(raw.files).every(
        ([path, hash]) =>
          typeof hash === 'string' &&
          path !== 'manifest.json' &&
          path
            .split('/')
            .every((part) => part && part !== '.' && part !== '..' && !part.includes('\\')),
      ) &&
      Array.isArray(bbox) &&
      bbox.length === 4 &&
      bbox.every(Number.isFinite) &&
      bbox[0] < bbox[2] &&
      bbox[1] < bbox[3],
    'manifest.json',
  );
  requireValid(
    raw.audience === 'local' || raw.audience === 'public',
    'manifest.json (audience must be local or public)',
  );
}

const adminLevels = new Set(['country', 'state', 'district', 'municipality', 'nuts3']);

function isTileIndex(tile: number, count: number): boolean {
  return Number.isSafeInteger(tile) && tile >= 0 && tile < count;
}

export function readAdminUnits(raw: unknown, tileCount: number): AdminUnit[] {
  const path = 'admin/units.json';
  requireValid(Array.isArray(raw), path);
  for (const [i, unit] of raw.entries()) {
    const row = `${path} (row ${i}`;
    requireValid(
      typeof unit?.id === 'string' && unit.id.length,
      `${row}: id must be a non-empty string)`,
    );
    requireValid(
      typeof unit?.name === 'string' && unit.name.length,
      `${row}: name must be a non-empty string)`,
    );
    requireValid(adminLevels.has(unit.level), `${row}: unknown admin level)`);
    requireValid(
      unit.centroid == null ||
        (Array.isArray(unit.centroid) &&
          unit.centroid.length === 2 &&
          unit.centroid.every(Number.isFinite)),
      `${row}: centroid must be [x, y])`,
    );
    requireValid(
      unit.tile == null || isTileIndex(unit.tile, tileCount),
      `${row}: tile is not a tile index in 0..${tileCount - 1})`,
    );
  }
  return raw;
}

export function readFragments(raw: Fragments, tileCount: number, owners?: Set<string>): Fragments {
  const path = 'tiles/fragments.json';
  requireValid(Array.isArray(raw?.tile), `${path} (tile must be an array)`);
  const count = raw.tile.length;
  const aligned = (column: unknown): column is unknown[] =>
    Array.isArray(column) && column.length === count;
  requireValid(
    aligned(raw.unit) && raw.unit.every((id) => typeof id === 'string'),
    `${path} (unit must contain ${count} strings)`,
  );
  for (const name of ['areaShare', 'popWeight'] as const) {
    requireValid(
      aligned(raw[name]) && raw[name].every(Number.isFinite),
      `${path} (${name} must contain ${count} numbers)`,
    );
  }
  requireValid(
    raw.pop === undefined ||
      (aligned(raw.pop) &&
        raw.pop.every((value) => value === null || (Number.isFinite(value) && value >= 0))),
    `${path} (pop must contain ${count} non-negative numbers or nulls)`,
  );
  requireValid(
    raw.tile.every((tile) => isTileIndex(tile, tileCount)),
    `${path} (tile outside 0..${tileCount - 1})`,
  );
  requireValid(
    !owners || raw.unit.every((id) => owners.has(id)),
    `${path} (fragment units absent from admin/units.json)`,
  );
  return raw;
}

export function validateIndex(raw: {
  count: number;
  q: number[];
  r: number[];
  country: (string | null)[];
  role: (TileRole | null)[];
}): TileIndex {
  const path = 'tiles/index.json';
  requireValid(raw && Number.isInteger(raw.count) && raw.count >= 0, path);
  const { count, q, r, country, role } = raw;
  requireValid(
    [q, r, country, role].every((array) => Array.isArray(array) && array.length === count),
    `${path} (count = ${count})`,
  );
  requireValid(
    q.every(isInt32) &&
      r.every(isInt32) &&
      country.every((value) => value === null || /^[A-Z]{2}$/.test(value)) &&
      role.every((value, i) =>
        country[i] === null ? value === null : value === 'full' || value === 'fog',
      ),
    path,
  );
  const byKey = new Map(q.map((value, index) => [tileKey(value, r[index]), index]));
  requireValid(byKey.size === count, path);
  return { count, q: Int32Array.from(q), r: Int32Array.from(r), country, role, byKey };
}

export async function checkReleaseHash(
  path: string,
  expected: string | undefined,
  bytes: ArrayBuffer,
  strict: boolean,
): Promise<void> {
  if (expected === undefined && !strict) return;
  if (!expected || !/^sha256:[a-f\d]{64}$/i.test(expected)) {
    const message = `Release file ${path} has an invalid SHA-256 entry in manifest.json`;
    if (strict) throw new ReleaseError('invalid', message);
    console.warn(message);
    return;
  }
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    if (strict) throw new ReleaseError('invalid', 'SHA-256 unavailable');
    return;
  }
  const digest = await subtle.digest('SHA-256', bytes);
  const actual = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  if (`sha256:${actual}` !== expected.toLowerCase()) {
    const message = `SHA-256 mismatch for release file ${path}`;
    if (strict) throw new ReleaseError('invalid', message);
    console.warn(message);
  }
}
