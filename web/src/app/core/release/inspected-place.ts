import type { ExplorerUnit } from './explorer-data';
import type { LakeCountries, Place } from './places';

export interface InspectedPlace {
  id: string;
  name: string;
  englishName?: string;
  level: 'municipality' | 'lake' | 'site';
  tile: number;
  regionTiles: readonly number[];
  lakeCountries?: LakeCountries;
}

export function municipalityOnMap(unit: ExplorerUnit): InspectedPlace {
  return {
    id: unit.id,
    name: unit.name,
    level: 'municipality',
    tile: unit.labelTile,
    regionTiles: unit.tiles.length ? unit.tiles : [unit.labelTile],
  };
}

export function inspectedPlace(place: Place | undefined): InspectedPlace | undefined {
  if (
    !place ||
    (place.level !== 'municipality' && place.level !== 'lake' && place.level !== 'site')
  )
    return undefined;
  return { ...place, level: place.level, regionTiles: place.regionTiles ?? [place.tile] };
}

export function inspectorPlaceName(
  place: InspectedPlace | undefined,
  municipality: string | undefined,
  language: 'de' | 'en',
): string | undefined {
  if (language === 'en' && place?.level !== 'municipality' && place?.englishName)
    return place.englishName;
  return place?.name ?? municipality;
}
