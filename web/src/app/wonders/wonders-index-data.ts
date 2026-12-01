import type { Language, Message } from '../core/i18n/i18n';
import { englishAdminName, foldPlaceName, municipalityContext } from '../core/release/places';
import type { AdminUnit } from '../core/release/release';
import type { WonderFeature, WonderSite } from '../core/release/wonder-features';
import { landmarkDisplay, type LandmarkSprite } from '../map/landmarks/landmark-display';

import { MODEL_POINT } from './wonder-statistic';

type LandmarkGroup = 'nature' | 'culture' | 'technology';
const groups = ['nature', 'culture', 'technology'] as const;
const spriteGroup: Record<LandmarkSprite, LandmarkGroup> = {
  stephansdom: 'culture',
  riesenrad: 'technology',
  hohensalzburg: 'culture',
  'stift-melk': 'culture',
  erzberg: 'technology',
  grossglockner: 'nature',
  castle: 'culture',
  abbey: 'culture',
  waterfall: 'nature',
  peak: 'nature',
  lake: 'nature',
  mine: 'technology',
  dam: 'technology',
  'old-town': 'culture',
  zwentendorf: 'technology',
  palace: 'culture',
  'pass-road': 'technology',
  bridge: 'technology',
  cave: 'nature',
  'ski-jump': 'technology',
};

export function landmarkGroup(wonder: WonderFeature): LandmarkGroup {
  if (wonder.id === 'curated-schafbergbahn') return 'technology';
  const { sprite } = landmarkDisplay(wonder);
  return sprite ? spriteGroup[sprite] : 'culture';
}

export function wonderCollection(wonders: readonly WonderFeature[], language: Language) {
  const byId = new Map(wonders.map((wonder) => [wonder.id, wonder]));
  const byName = (a: WonderFeature, b: WonderFeature) =>
    a.name[language].localeCompare(b.name[language], language);
  const byTierAndName = (a: WonderFeature, b: WonderFeature) =>
    landmarkDisplay(a).tier - landmarkDisplay(b).tier || byName(a, b);
  const size = (wonder: WonderFeature) => wonder.statistic?.value ?? 0;
  const bySize = (a: WonderFeature, b: WonderFeature) => size(b) - size(a);
  const parks = wonders.filter(({ kind }) => kind === 'park').sort(bySize);
  const heritage = wonders.filter(({ kind }) => kind === 'unesco').sort(byName);
  const mostSites = [...heritage].sort(bySize)[0];
  const candidates: [Message, WonderFeature | undefined][] = [
    ['wonderRecordPeak', byId.get('highest-peak')],
    ['wonderRecordLake', byId.get('largest-lake')],
    ['wonderRecordGlacier', byId.get('largest-glacier')],
    ['wonderRecordPark', parks[0]],
    ['wonderRecordSites', mostSites?.sites.length > 1 ? mostSites : undefined],
  ];

  const landmarks = wonders.filter(({ kind }) => kind === 'curated');
  const great = landmarks
    .filter((wonder) => landmarkDisplay(wonder).tier === 1)
    .sort((a, b) => landmarkDisplay(a).rank - landmarkDisplay(b).rank);
  const rest = landmarks.filter((wonder) => landmarkDisplay(wonder).tier !== 1).sort(byTierAndName);
  return {
    records: candidates.flatMap(([label, wonder]) => (wonder ? [{ label, wonder }] : [])),
    model: byId.get(MODEL_POINT),
    great,
    parks,
    heritage,
    more: groups.map((group) => ({
      group,
      wonders: rest.filter((wonder) => landmarkGroup(wonder) === group),
    })),
    ordered: [...wonders].sort(byTierAndName),
  };
}

export interface WonderHit {
  wonder: WonderFeature;
  site?: WonderSite;
}

export function findWonders(wonders: readonly WonderFeature[], query: string) {
  const matches = ({ name }: WonderFeature | WonderSite) =>
    foldPlaceName(name.de).includes(query) || foldPlaceName(name.en).includes(query);
  return wonders.flatMap<WonderHit>((wonder) => {
    if (matches(wonder)) return [{ wonder }];
    const sites = wonder.sites.filter(matches);
    if (!sites.length) return [];
    return [{ wonder, site: sites.length === 1 ? sites[0] : undefined }];
  });
}

export function wonderPlaces(units: readonly AdminUnit[]) {
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  const states = new Map<string, AdminUnit>();
  for (const unit of units) {
    if (unit.level !== 'municipality' || unit.iso !== 'AT') continue;
    const { state } = municipalityContext(unit, byId);
    if (state) states.set(unit.id, state);
  }
  return { byId, states };
}

export function wonderPlaceLine(
  wonder: WonderFeature,
  places: ReturnType<typeof wonderPlaces>,
  language: Language,
  parkStates: readonly AdminUnit[] = [],
): string {
  const municipalities = new Set(wonder.sites.flatMap((site) => site.municipalities));
  const states =
    wonder.kind === 'park'
      ? parkStates
      : [...municipalities].flatMap((id) => places.states.get(id) ?? []);
  const localName = (unit: AdminUnit) =>
    (language === 'en' ? englishAdminName(unit) : unit.label?.de) ?? unit.name;
  const names = [...states].sort((a, b) => a.code.localeCompare(b.code)).map(localName);
  if (wonder.kind !== 'park' && wonder.sites.length === 1 && municipalities.size === 1) {
    const municipality = places.byId.get(wonder.sites[0].municipalities[0]);
    if (municipality) names.unshift(localName(municipality));
  }
  return [...new Set(names)].join(' · ');
}
