import type { Manifest } from './release';
import { requireValid } from './release-error';

export const RELIEF_INVENTORY = 'relief-tiles.json';
export const MAX_RELIEF_INVENTORY_BYTES = 2 * 1024 * 1024;
export const reliefTile = (path: string) =>
  /^relief\/(?:(?:normal|ao)\/)?\d+\/-?\d+_-?\d+\.webp$/.test(path);

export function readReliefInventory(shard: Pick<Manifest, 'files' | 'sizes'>, manifest: Manifest) {
  const { files, sizes } = shard ?? {};
  requireValid(
    files &&
      sizes &&
      typeof files === 'object' &&
      typeof sizes === 'object' &&
      !Array.isArray(files) &&
      !Array.isArray(sizes),
    RELIEF_INVENTORY,
  );
  const keys = Object.keys(files);
  requireValid(
    keys.length > 0 &&
      keys.length === Object.keys(sizes!).length &&
      keys.every(
        (path) =>
          reliefTile(path) &&
          !Object.hasOwn(manifest.files, path) &&
          !Object.hasOwn(manifest.sizes ?? {}, path) &&
          typeof files[path] === 'string' &&
          /^sha256:[0-9a-f]{64}$/.test(files[path]) &&
          Number.isInteger(sizes[path]) &&
          sizes[path] > 0 &&
          sizes[path] <= 2147483647,
      ),
    RELIEF_INVENTORY,
  );
  return { files, sizes };
}
