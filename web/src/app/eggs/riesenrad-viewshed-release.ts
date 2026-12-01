import { englishAdminName, indexPlaces } from '../core/release/places';
import type { AdminUnit, Release } from '../core/release/release';
import type { WonderSite } from '../core/release/wonder-features';
import { RIESENRAD_ID } from './riesenrad-id';
import { computeViewshed, type Viewshed, type ViewshedInput } from './riesenrad-viewshed';

const adminLabel = (unit: AdminUnit) => ({
  de: unit.label?.de ?? unit.name,
  en: englishAdminName(unit) ?? unit.name,
});

export async function loadViewshed(
  release: Release,
  site: WonderSite,
  signal?: AbortSignal,
): Promise<Viewshed | null> {
  if (!release.metricsById.has('elev.mean')) return null;
  const [mean, max, terrain] = await Promise.all([
    release.metric('elev.mean'),
    release.metricsById.has('elev.max') ? release.metric('elev.max') : undefined,
    release.metricsById.has('terrain.class') ? release.metric('terrain.class') : undefined,
  ]);
  signal?.throwIfAborted();
  const municipalitiesByTile: (ReturnType<typeof adminLabel> | undefined)[] = [];
  if (release.placeSummary) {
    release.placeSummary.dominantMunicipality.forEach((row, tile) => {
      if (row !== null) municipalitiesByTile[tile] = adminLabel(release.units[row]);
    });
  } else {
    for (const [tile, { unit }] of indexPlaces(release).municipality) {
      municipalitiesByTile[tile] = adminLabel(unit);
    }
  }
  const input: ViewshedInput = {
    observer: [site.x, site.y],
    observerTile: site.tile,
    q: release.tiles.q,
    r: release.tiles.r,
    mean: mean.values,
    max: max?.values,
    terrain: terrain?.values,
    municipalitiesByTile,
    municipalityCentres: release.units.flatMap((unit) =>
      unit.level === 'municipality' && unit.name && unit.centroid?.every(Number.isFinite)
        ? [{ name: adminLabel(unit), point: unit.centroid }]
        : [],
    ),
    landmarks: release.wonders
      ?.filter(({ id, kind }) => id !== RIESENRAD_ID && (kind === 'curated' || kind === 'peak'))
      .flatMap(({ sites }) => sites.map(({ name, x, y }) => ({ name, point: [x, y] }))),
  };
  if (typeof Worker === 'undefined') return computeViewshed(input);
  const worker = new Worker(new URL('./riesenrad-viewshed.worker', import.meta.url), {
    type: 'module',
  });
  let abort: (() => void) | undefined;
  try {
    return await new Promise<Viewshed | null>((resolve, reject) => {
      abort = () => reject(signal?.reason);
      signal?.addEventListener('abort', abort, { once: true });
      worker.onmessage = ({ data }: MessageEvent<Viewshed | null>) => resolve(data);
      worker.onerror = reject;
      worker.onmessageerror = reject;
      worker.postMessage(input);
    });
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
    worker.terminate();
  }
}
