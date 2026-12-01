import { center, type Point, DIRECTIONS, neighbour, tileKey } from '../core/grid/grid';
import type { MunicipalityLabel } from '../core/release/places';
import type { MetricValue, TileIndex } from '../core/release/release';
import { settlementLevel } from './terrain-detail';
import type { SettlementSlots } from './settlement-art';

export interface VillageSite {
  id: string;
  tile: number;
  point: Point;
}

export type ClosePlace = MunicipalityLabel & { siteArt?: 'industry' | 'landmark' };

/** Keep labels with the settlement art they describe at close zoom. */
export function closePlaceAnchors(
  places: readonly MunicipalityLabel[],
  tiles: TileIndex,
  built: readonly MetricValue[],
  owners: ReadonlyMap<number, string>,
  village?: VillageSite,
  slots?: SettlementSlots,
): ClosePlace[] {
  return places.map((place) => {
    if (place.id === village?.id) {
      // Hallstatt's village sprite sits on the west bank. Keep the dot on the site.
      return { ...place, tile: village.tile, point: village.point, siteArt: 'landmark' };
    }
    const siteTile = slots?.siteLabels?.get(place.id);
    if (siteTile !== undefined) {
      return {
        ...place,
        tile: siteTile,
        point: center(tiles.q[siteTile], tiles.r[siteTile]),
        siteArt: 'industry',
      };
    }
    const cityTile = slots?.cityLabels.get(place.id);
    if (cityTile !== undefined) {
      return { ...place, tile: cityTile, point: center(tiles.q[cityTile], tiles.r[cityTile]) };
    }
    if (!place.overview || place.population < 20_000) return place;
    const origin = place.tile;
    let tile = origin;
    const level = (i: number) => (slots?.cells.get(i) === null ? 0 : settlementLevel(built[i]));
    const q = tiles.q[origin];
    const r = tiles.r[origin];
    for (const dir of DIRECTIONS) {
      const next = neighbour(q, r, dir);
      const index = tiles.byKey.get(tileKey(next.q, next.r));
      if (index !== undefined && owners.get(index) === place.id && level(index) > level(tile)) {
        tile = index;
      }
    }
    return tile === origin
      ? place
      : { ...place, tile, point: center(tiles.q[tile], tiles.r[tile]) };
  });
}
