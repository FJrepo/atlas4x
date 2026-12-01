import { hexAt } from '../grid/grid';
import { requireValid } from './release-error';
import type { AdminUnit, Label, TileIndex, UnescoFeature } from './release';

export const WONDER_FILE = 'tiles/wonder-features.json';
export const WONDER_KINDS = ['peak', 'lake', 'glacier', 'park', 'unesco', 'curated'] as const;
export type WonderKind = (typeof WONDER_KINDS)[number];

export interface WonderStatistic {
  name: Label;
  value: number;
  unit: 'm' | 'km²' | 'sites';
  method: Label;
  resolution: Label;
}
export interface WonderSite {
  id: string;
  qid?: string | null;
  name: Label;
  tile: number;
  x: number;
  y: number;
  municipalities: string[];
}
export interface WonderFeature {
  id: string;
  kind: WonderKind;
  name: Label;
  statistic?: WonderStatistic | null;
  reason?: Label | null;
  sources: string[];
  sites: WonderSite[];
}

function labelled(label: Label | undefined | null): boolean {
  return (
    typeof label?.de === 'string' &&
    !!label.de.trim() &&
    typeof label.en === 'string' &&
    !!label.en.trim()
  );
}

export function validateWonders(
  data: unknown,
  tiles: TileIndex,
  units: readonly AdminUnit[],
  sources: ReadonlySet<string>,
  unesco: ReadonlyMap<number, readonly UnescoFeature[]>,
): WonderFeature[] {
  requireValid(Array.isArray(data) && data.length > 0, WONDER_FILE);
  const municipalities = new Set(
    units.filter(({ iso, level }) => iso === 'AT' && level === 'municipality').map(({ id }) => id),
  );
  const components = new Map([...unesco.values()].flat().map((site) => [site.id, site]));
  let previous = '';
  for (const row of data as WonderFeature[]) {
    requireValid(
      row &&
        typeof row.id === 'string' &&
        /^[a-z][a-z0-9-]+$/.test(row.id) &&
        row.id > previous &&
        WONDER_KINDS.includes(row.kind) &&
        labelled(row.name) &&
        Array.isArray(row.sources) &&
        row.sources.length > 0 &&
        row.sources.every((source) => sources.has(source)) &&
        Array.isArray(row.sites) &&
        row.sites.length > 0 &&
        (row.kind === 'unesco' || row.sites.length === 1),
      WONDER_FILE,
    );
    previous = row.id;
    const stat = row.statistic;
    const unit = row.kind === 'peak' ? 'm' : row.kind === 'unesco' ? 'sites' : 'km²';
    requireValid(
      row.kind === 'curated'
        ? stat == null && labelled(row.reason)
        : stat &&
            stat.unit === unit &&
            Number.isFinite(stat.value) &&
            stat.value > 0 &&
            labelled(stat.name) &&
            labelled(stat.method) &&
            labelled(stat.resolution) &&
            (row.kind !== 'unesco' || stat.value === row.sites.length),
      WONDER_FILE,
    );
    for (const site of row.sites) {
      requireValid(
        site &&
          typeof site.id === 'string' &&
          /^[a-z0-9][a-z0-9-]+$/.test(site.id) &&
          labelled(site.name) &&
          Number.isInteger(site.tile) &&
          site.tile >= 0 &&
          site.tile < tiles.count &&
          Number.isFinite(site.x) &&
          Number.isFinite(site.y) &&
          (site.qid == null
            ? row.kind !== 'curated' && row.kind !== 'unesco'
            : typeof site.qid === 'string' && /^Q[1-9][0-9]*$/.test(site.qid)) &&
          Array.isArray(site.municipalities) &&
          site.municipalities.length > 0 &&
          site.municipalities.every((id) => municipalities.has(id)) &&
          new Set(site.municipalities).size === site.municipalities.length,
        WONDER_FILE,
      );
      const { q, r } = hexAt(site.x, site.y);
      requireValid(q === tiles.q[site.tile] && r === tiles.r[site.tile], WONDER_FILE);
      if (row.kind === 'unesco') {
        const original = components.get(site.id);
        requireValid(
          original &&
            row.id === 'unesco-' + site.id.split('-')[0] &&
            original.tile === site.tile &&
            original.qid === site.qid &&
            original.name.de === site.name.de &&
            original.name.en === site.name.en &&
            original.x === site.x &&
            original.y === site.y,
          WONDER_FILE,
        );
        components.delete(site.id);
      }
    }
  }
  requireValid(components.size === 0, WONDER_FILE);
  return data as WonderFeature[];
}
