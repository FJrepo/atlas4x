import indexAtlas from '../../assets/wonders/wonders.json';
import type { WonderFeature, WonderSite } from '../core/release/wonder-features';
import { landmarkDisplay, type LandmarkSprite } from '../map/landmarks/landmark-display';
import { landmarkPictureFrame } from './wonder-picture';

type PicturedWonder = Pick<WonderFeature, 'id' | 'kind'>;
type PicturedSite = Pick<WonderSite, 'id'>;

type IndexSprite = keyof typeof indexAtlas.sprites;
type WonderSprite = LandmarkSprite | IndexSprite;

// Reviewed parent pictures from the Wonders art study, keyed by release feature ID.
const parentPictures = new Map<string, WonderSprite>([
  ['curated-arlberg-strassentunnel', 'tunnel-1'],
  ['curated-europabruecke', 'roadbridge-1'],
  ['curated-goldenes-dachl', 'goldenroof-1'],
  ['curated-grazer-uhrturm', 'clock-1'],
  ['curated-heukuppe', 'plateau-1'],
  ['curated-hoher-ifen', 'plateau-1'],
  ['curated-hundertwasserhaus', 'colourhouse-1'],
  ['curated-pasterze', 'glacier-1'],
  ['curated-schafbergbahn', 'rack-1'],
  ['curated-schloegener-schlinge', 'riverbend-1'],
  ['curated-stift-admont', 'cloister-1'],
  ['largest-glacier', 'glacier-1'],
  ['largest-lake', 'reeds-1'],
  ['unesco-1033', 'stephansdom'],
  ['unesco-1133quinquies', 'beech-1'],
  ['unesco-1363', 'piles-1'],
  ['unesco-1608ter', 'limes-2'],
  ['unesco-1613bis', 'spa-1'],
  ['unesco-772rev', 'reeds-1'],
  ['unesco-784', 'hohensalzburg'],
  ['unesco-785', 'viaduct-1'],
  ['unesco-806bis', 'hallstatt-2'],
  ['unesco-970bis', 'wachau-2'],
]);

export function wonderIndexPicture(
  wonder: PicturedWonder,
  site?: PicturedSite,
): WonderSprite | null {
  const fallback = landmarkDisplay(wonder).sprite;
  const parent = parentPictures.get(wonder.id) ?? fallback;
  if (wonder.id === 'unesco-931ter' && site?.id === '931ter-002') return 'palace';
  return parent;
}

function isIndexSprite(sprite: WonderSprite): sprite is IndexSprite {
  return Object.hasOwn(indexAtlas.sprites, sprite);
}

export function wonderIndexPictureFrame(
  wonder: PicturedWonder,
  tier: '64' | '160',
  site?: PicturedSite,
) {
  const sprite = wonderIndexPicture(wonder, site);
  if (!sprite) return null;
  if (isIndexSprite(sprite)) {
    const sheet = indexAtlas.atlases[tier];
    return {
      frame: indexAtlas.sprites[sprite].sizes[tier],
      sheet,
      url: `assets/wonders/${sheet.image}`,
    };
  }
  return landmarkPictureFrame(sprite, tier);
}
