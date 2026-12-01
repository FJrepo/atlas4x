import type { Point } from '../../core/grid/grid';
import type { Label } from '../../core/release/release';
import type { WonderFeature, WonderKind } from '../../core/release/wonder-features';

/**
 * Sprite ids of the landmark atlas (`assets/landmarks/landmarks.json`): seven signature places and the
 * generic types of `tools/landmarks`, in atlas order.
 */
export const LANDMARK_SPRITES = [
  'stephansdom',
  'riesenrad',
  'hohensalzburg',
  'stift-melk',
  'erzberg',
  'grossglockner',
  'castle',
  'abbey',
  'waterfall',
  'peak',
  'lake',
  'mine',
  'dam',
  'old-town',
  'zwentendorf',
  'palace',
  'pass-road',
  'bridge',
  'cave',
  'ski-jump',
] as const;
export type LandmarkSprite = (typeof LANDMARK_SPRITES)[number];

/** 1: overview, 2: regional views, 3: close views. */
export type LandmarkTier = 1 | 2 | 3;

/**
 * How a wonder is drawn on the map. Presentation only: names, points and statistics come from the
 * release. `drawnBy` names a replacement sprite when that wonder is present in the release.
 * `sprite: null` is used for wonders drawn as areas (national parks).
 */
export interface LandmarkDisplay {
  sprite: LandmarkSprite | null;
  tier: LandmarkTier;
  drawnBy?: string;
  /** Hex width (CSS px) from which the sprites appear, when later than the tier's threshold. */
  minZoom?: number;
}

const show = (sprite: LandmarkSprite, tier: LandmarkTier, minZoom?: number): LandmarkDisplay =>
  minZoom === undefined ? { sprite, tier } : { sprite, tier, minZoom };
const drawnBy = (id: string, sprite: LandmarkSprite): LandmarkDisplay => ({
  sprite,
  tier: 3,
  drawnBy: id,
});
const AREA: LandmarkDisplay = { sprite: null, tier: 1 };

/**
 * The display table, in map priority order: earlier entries win collisions. Tiers follow
 * `docs/landmark-curation.md` (tier 1: national landmarks for the overview). Curated types with a
 * generic sprite: palaces → palace, castles and fortresses → castle, churches → abbey, caves → cave,
 * alpine roads → pass road (also the Arlberg road tunnel, which carries the pass route under the
 * mountain), bridges and railway viaducts → bridge (also the Semmering Railway, whose icon is its
 * viaducts), the ski jump → ski jump. Types without a sprite of their own use the nearest generic:
 * the Schafberg rack railway → peak (the mountain it climbs), hydro power plants → dam, single
 * buildings in a town → old town.
 */
export const LANDMARK_DISPLAY: Readonly<Record<string, LandmarkDisplay>> = {
  // Tier 1: about 15–20 on the overview.
  'highest-peak': show('grossglockner', 1),
  'curated-stephansdom': show('stephansdom', 1),
  'curated-hohensalzburg': show('hohensalzburg', 1),
  'curated-stift-melk': show('stift-melk', 1),
  'curated-erzberg': show('erzberg', 1),
  'curated-wiener-riesenrad': show('riesenrad', 1),
  'curated-krimmler-wasserfaelle': show('waterfall', 1),
  'curated-hallstaetter-see': show('lake', 1),
  'largest-lake': show('lake', 1),
  'curated-schoenbrunn': show('palace', 1),
  'curated-grossvenediger': show('peak', 1),
  'curated-hochosterwitz': show('castle', 1),
  'curated-basilika-mariazell': show('abbey', 1),
  'curated-eisriesenwelt': show('cave', 1),
  'curated-esterhazy': show('palace', 1),
  'curated-grossglockner-hochalpenstrasse': show('pass-road', 1),
  // The Großglockner sprite carries the Pasterze glacier (footprint 3).
  'curated-pasterze': drawnBy('highest-peak', 'peak'),

  // Tier 2: regional views.
  'unesco-806bis': show('old-town', 2),
  'unesco-931ter': show('old-town', 2),
  'unesco-970bis': show('old-town', 2),
  'unesco-785': show('bridge', 2),
  'unesco-1613bis': show('old-town', 2),
  'curated-festung-kufstein': show('castle', 2),
  'curated-stift-admont': show('abbey', 2),
  'curated-stift-goettweig': show('abbey', 2),
  'curated-schloss-ambras': show('palace', 2),
  'curated-burg-forchtenstein': show('castle', 2),
  'curated-goldenes-dachl': show('old-town', 2),
  'curated-grazer-uhrturm': show('old-town', 2),
  'curated-hundertwasserhaus': show('old-town', 2),
  'curated-koelnbrein-staumauer': show('dam', 2),
  'curated-kraftwerk-kaprun': show('dam', 2),
  'curated-europabruecke': show('bridge', 2),
  'curated-kalte-rinne-viadukt': show('bridge', 2),
  'curated-zwentendorf': show('zwentendorf', 2),
  'curated-achensee': show('lake', 2),
  'curated-traunsee': show('lake', 2),
  'curated-vorderer-gosausee': show('lake', 2),
  'curated-gruener-see': show('lake', 2),
  'curated-schloegener-schlinge': show('lake', 2),
  'highest-dem-cell': show('peak', 2),
  'largest-glacier': show('peak', 2),
  'curated-weisskugel': show('peak', 2),
  'curated-schesaplana': show('peak', 2),
  'curated-parseierspitze': show('peak', 2),
  'curated-rote-wand': show('peak', 2),
  'curated-hoher-ifen': show('peak', 2),
  'curated-oetscher': show('peak', 2),
  'curated-heukuppe': show('peak', 2),
  'curated-hochobir': show('peak', 2),
  'curated-dachstein-rieseneishoehle': show('cave', 2),
  'curated-lurgrotte': show('cave', 2),
  'curated-schafbergbahn': show('peak', 2),
  'curated-bergisel-schanze': show('ski-jump', 2),
  'curated-arlberg-strassentunnel': show('pass-road', 2),

  // Tier 3: close views. Serial World Heritage components come last and only on close views,
  // so a row of identical sprites does not line the Danube or the lakes.
  'curated-hochlantsch': show('peak', 3),
  'curated-burg-kreuzenstein': show('castle', 3),
  'curated-schattenburg': show('castle', 3),
  'unesco-1363': show('lake', 3, 80),
  'unesco-1133quinquies': show('peak', 3, 80),
  'unesco-1608ter': show('castle', 3, 100),

  // Pictured by a tier 1 sprite on the same tile.
  'unesco-1033': drawnBy('curated-stephansdom', 'old-town'),
  'unesco-784': drawnBy('curated-hohensalzburg', 'old-town'),
  'unesco-786': drawnBy('curated-schoenbrunn', 'palace'),
  'unesco-772rev': drawnBy('largest-lake', 'lake'),

  // National parks are an area tint with an outline and a name, not a sprite.
  'park-donau-auen': AREA,
  'park-gesause': AREA,
  'park-hohe-tauern': AREA,
  'park-kalkalpen': AREA,
  'park-neusiedler-see-seewinkel': AREA,
  'park-thayatal': AREA,
};

/** Components of a serial property that differ from the property's sprite, by site id. */
export const SITE_SPRITES: Readonly<Record<string, LandmarkSprite>> = {
  '931ter-002': 'palace', // Schloss Eggenberg
};

/**
 * Deliberate fallback for wonders the table does not know (a newer release): the generic sprite of
 * the wonder kind, in a lower tier, so an unknown entry never crowds the overview.
 */
export const KIND_FALLBACK: Readonly<Record<WonderKind, LandmarkDisplay>> = {
  peak: show('peak', 2),
  lake: show('lake', 2),
  glacier: show('peak', 2),
  park: AREA,
  unesco: show('old-town', 3),
  curated: show('old-town', 3),
};

const RANKS = new Map(Object.keys(LANDMARK_DISPLAY).map((id, rank) => [id, rank]));

export interface ResolvedDisplay extends LandmarkDisplay {
  /** Position in the priority order (lower wins). */
  rank: number;
  /** True when the entry came from KIND_FALLBACK. */
  fallback: boolean;
}

export function landmarkDisplay({ id, kind }: Pick<WonderFeature, 'id' | 'kind'>): ResolvedDisplay {
  const known = LANDMARK_DISPLAY[id];
  if (known) return { ...known, rank: RANKS.get(id)!, fallback: false };
  const fallback = KIND_FALLBACK[kind];
  return { ...fallback, rank: RANKS.size + fallback.tier, fallback: true };
}

/** One sprite on the map: a wonder site, or the first site of a wonder on a tile. */
export interface LandmarkSite {
  /** Unique key: wonder id, plus the tile for serial properties. */
  key: string;
  wonderId: string;
  kind: WonderKind;
  name: Label;
  tile: number;
  municipalities: readonly string[];
  /** EPSG:3035 metres. */
  point: Point;
  sprite: LandmarkSprite;
  tier: LandmarkTier;
  rank: number;
  minZoom?: number;
}

/** A national park's name, placed at its published site point. */
export interface ParkSite {
  wonderId: string;
  name: Label;
  tile: number;
  point: Point;
}

/**
 * Map sprites for the release's wonders, in priority order (tier, then table order). A serial
 * property gets one sprite per tile; wonders drawn by another entry or as an area get none.
 */
export function landmarkSites(wonders: readonly WonderFeature[]): LandmarkSite[] {
  const sites: LandmarkSite[] = [];
  const ids = new Set(wonders.map(({ id }) => id));
  for (const wonder of wonders) {
    const display = landmarkDisplay(wonder);
    if (!display.sprite || (display.drawnBy && ids.has(display.drawnBy))) continue;
    const tiles = new Set<number>();
    for (const site of wonder.sites) {
      if (tiles.has(site.tile)) continue;
      tiles.add(site.tile);
      sites.push({
        key: wonder.sites.length > 1 ? `${wonder.id}@${site.tile}` : wonder.id,
        wonderId: wonder.id,
        kind: wonder.kind,
        name: wonder.sites.length > 1 ? site.name : wonder.name,
        tile: site.tile,
        municipalities: site.municipalities,
        point: [site.x, site.y],
        sprite: SITE_SPRITES[site.id] ?? display.sprite,
        tier: display.tier,
        rank: display.rank,
        ...(display.minZoom !== undefined && { minZoom: display.minZoom }),
      });
    }
  }
  return sites.sort((a, b) => a.tier - b.tier || a.rank - b.rank || a.tile - b.tile);
}

export function parkSites(wonders: readonly WonderFeature[]): ParkSite[] {
  return wonders
    .filter(({ kind }) => kind === 'park')
    .map(({ id, name, sites: [site] }) => ({
      wonderId: id,
      name,
      tile: site.tile,
      point: [site.x, site.y] as const,
    }));
}
