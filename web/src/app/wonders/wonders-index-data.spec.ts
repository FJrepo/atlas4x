import { describe, expect, it } from 'vitest';
import { messageText, type Language, type Message } from '../core/i18n/i18n';
import type { AdminUnit } from '../core/release/release';
import type { WonderFeature, WonderKind } from '../core/release/wonder-features';
import { landmarkDisplay } from '../map/landmarks/landmark-display';
import { wonderIndexPicture, wonderIndexPictureFrame } from './wonder-index-picture';
import { formatWonderStatistic } from './wonder-statistic';
import {
  findWonders,
  landmarkGroup,
  wonderCollection,
  wonderPlaceLine,
  wonderPlaces,
} from './wonders-index-data';

const label = (de: string, en = de) => ({ de, en });
const site = (id: string, de: string, en: string, municipalities: string[]) => ({
  id,
  name: label(de, en),
  municipalities,
  tile: 0,
  x: 0,
  y: 0,
});
const wonder = (id: string, kind: WonderKind, value = 1): WonderFeature => ({
  id,
  kind,
  sources: [],
  name: label(id),
  sites: [site(id, id, id, [])],
  statistic:
    kind === 'curated'
      ? null
      : {
          unit: kind === 'peak' ? 'm' : kind === 'unesco' ? 'sites' : 'km²',
          value,
          name: label('Statistik', 'Statistic'),
          method: label('Methode', 'Method'),
          resolution: label('Auflösung', 'Resolution'),
        },
});

const i18n = (language: Language) => ({
  number: (value: number, options?: Intl.NumberFormatOptions) =>
    value.toLocaleString(language, options),
  text: (key: Message) => messageText(key, language),
});

describe('wonder statistics', () => {
  it('rounds in both languages and reserves the approximation sign for the model', () => {
    expect(formatWonderStatistic(wonder('highest-peak', 'peak', 3798), i18n('en'))?.text).toBe(
      '3,798 m',
    );
    expect(
      formatWonderStatistic(wonder('highest-dem-cell', 'peak', 3738.25), i18n('de'))?.text,
    ).toBe('≈ 3.738 m');
    expect(
      formatWonderStatistic(wonder('park-hohe-tauern', 'park', 1856.705), i18n('de'))?.text,
    ).toBe('1.857 km²');
    expect(
      formatWonderStatistic(wonder('largest-glacier', 'glacier', 13.924), i18n('de'))?.text,
    ).toBe('13,9 km²');
    expect(formatWonderStatistic(wonder('lake', 'lake', 20), i18n('en'))?.text).toBe('20.0 km²');
    expect(formatWonderStatistic(wonder('lake', 'lake', 100), i18n('en'))?.text).toBe('100 km²');
  });

  it('shows only multiple World Heritage locations and leaves curated peaks unmeasured', () => {
    expect(formatWonderStatistic(wonder('one', 'unesco'), i18n('de'))).toBeNull();
    expect(formatWonderStatistic(wonder('two', 'unesco', 2), i18n('de'))?.text).toBe('2 Standorte');
    expect(formatWonderStatistic(wonder('two', 'unesco', 2), i18n('en'))?.text).toBe('2 locations');
    expect(
      formatWonderStatistic(wonder('curated-grossvenediger', 'curated'), i18n('de')),
    ).toBeNull();
  });
});

describe('wonder collection', () => {
  it('uses release winners and ranks parks by area, omitting unavailable records', () => {
    const model = wonder('highest-dem-cell', 'peak', 4000);
    const peak = wonder('highest-peak', 'peak', 3500);
    const small = wonder('park-a', 'park', 80);
    const large = wonder('park-b', 'park', 150);
    const one = wonder('unesco-a', 'unesco');
    const two = { ...wonder('unesco-b', 'unesco', 2), sites: [one.sites[0], peak.sites[0]] };
    const collection = wonderCollection([small, model, one, large, peak, two], 'en');
    expect(collection.records.map(({ wonder }) => wonder.id)).toEqual([peak.id, large.id, two.id]);
    expect(collection.model).toBe(model);
    expect(collection.parks).toEqual([large, small]);
    expect(wonderCollection([one], 'de').records).toEqual([]);
  });

  it('uses map priority for picture cards and the sprite table for other landmarks', () => {
    const featured = [
      'curated-wiener-riesenrad',
      'curated-stephansdom',
      'curated-hohensalzburg',
    ].map((id) => wonder(id, 'curated'));
    const railway = wonder('curated-schafbergbahn', 'curated');
    const unknown = wonder('curated-new', 'curated');
    const unknownOther = wonder('curated-bergisel-schanze', 'curated');
    const collection = wonderCollection([railway, unknown, ...featured], 'de');
    expect(collection.great).toEqual([featured[1], featured[2], featured[0]]);
    expect(collection.more.map(({ wonders }) => wonders)).toEqual([[], [unknown], [railway]]);
    expect(landmarkGroup(unknownOther)).toBe('technology');
  });

  it('folds bilingual names and distinguishes a unique site from a property hit', () => {
    const property = {
      ...wonder('unesco-a', 'unesco', 2),
      name: label('Kulturerbe', 'Cultural heritage'),
      sites: [
        site('a', 'Römerbad', 'Roman Baths', []),
        site('b', 'Römermuseum', 'Roman Museum', []),
      ],
    };
    expect(findWonders([property], 'roemerbad')).toEqual([]);
    expect(findWonders([property], 'romerbad')).toEqual([
      { wonder: property, site: property.sites[0] },
    ]);
    expect(findWonders([property], 'roman baths')).toEqual([
      { wonder: property, site: property.sites[0] },
    ]);
    expect(findWonders([property], 'roman')).toEqual([{ wonder: property }]);
    expect(findWonders([property], 'heritage')).toEqual([{ wonder: property }]);
  });
});

describe('Wonders index pictures', () => {
  it('shares a new motif between the Neusiedler See record and heritage row', () => {
    const lake = wonder('largest-lake', 'lake');
    const heritage = wonder('unesco-772rev', 'unesco');

    expect(wonderIndexPicture(lake)).toBe('reeds-1');
    expect(wonderIndexPicture(heritage)).toBe('reeds-1');
    expect(wonderIndexPictureFrame(lake, '160')?.url).toBe('assets/wonders/wonders-160.png');
    expect(wonderIndexPictureFrame(heritage, '64')?.url).toBe('assets/wonders/wonders-64.png');
    expect(landmarkDisplay(lake).sprite).toBe('lake');
    expect(landmarkDisplay(heritage).drawnBy).toBe('largest-lake');
  });

  it('uses reviewed signatures and retains the map picture for other entries', () => {
    const vienna = wonder('unesco-1033', 'unesco');
    const railway = wonder('curated-schafbergbahn', 'curated');

    expect(wonderIndexPicture(vienna)).toBe('stephansdom');
    expect(landmarkDisplay(vienna).sprite).toBe('old-town');
    expect(wonderIndexPicture(railway)).toBe('rack-1');
    expect(landmarkGroup(railway)).toBe('technology');
    expect(wonderIndexPicture(wonder('unesco-786', 'unesco'))).toBe('palace');
    expect(wonderIndexPicture(wonder('older-peak-id', 'peak'))).toBe('peak');
    expect(wonderIndexPictureFrame(wonder('park-hohe-tauern', 'park'), '160')).toBeNull();
  });

  it('shows the palace only for a matched Eggenberg component of Graz', () => {
    const graz = {
      ...wonder('unesco-931ter', 'unesco', 2),
      name: label('Stadt Graz und Schloss Eggenberg', 'City of Graz and Schloss Eggenberg'),
      sites: [
        site('931ter-001', 'Innere Stadt', 'Historic Centre', []),
        site('931ter-002', 'Schloss Eggenberg', 'Eggenberg Castle, Graz', []),
      ],
    };
    const [cityHit] = findWonders([graz], 'city of graz');
    const [palaceHit] = findWonders([graz], 'eggenberg castle');

    expect(wonderIndexPicture(graz, cityHit.site)).toBe('old-town');
    expect(wonderIndexPicture(graz, palaceHit.site)).toBe('palace');
    expect(wonderIndexPicture(graz, graz.sites[0])).toBe('old-town');
    expect(wonderIndexPicture(wonder('other-property', 'unesco'), palaceHit.site)).toBe('old-town');
  });
});

describe('wonder places', () => {
  const unit = (
    id: string,
    name: string,
    level: AdminUnit['level'],
    parents: string[] = [],
  ): AdminUnit => ({
    id,
    code: id,
    level,
    name,
    parents,
    iso: 'AT',
    centroid: [0, 0],
    tile: 0,
  });
  const vienna = unit('9', 'Wien', 'state');
  const lowerAustria = unit('3', 'Niederösterreich', 'state');
  const district = unit('10', 'Baden', 'district', ['3']);
  const city = unit('11', 'Baden', 'municipality', ['10']);
  const wien = unit('12', 'Wien', 'municipality', ['9']);
  const places = wonderPlaces([vienna, lowerAustria, district, city, wien]);
  const localWonder = {
    ...wonder('curated-example', 'curated'),
    sites: [site('a', 'A', 'A', ['11'])],
  };

  it('uses the district ancestry, exonyms and deduplicated names', () => {
    expect(wonderPlaceLine(localWonder, places, 'de')).toBe('Baden · Niederösterreich');
    expect(wonderPlaceLine(localWonder, places, 'en')).toBe('Baden · Lower Austria');
    const capital = { ...localWonder, sites: [site('b', 'B', 'B', ['12'])] };
    expect(wonderPlaceLine(capital, places, 'en')).toBe('Vienna');
    expect(
      wonderPlaceLine(
        { ...capital, sites: [...capital.sites, ...localWonder.sites] },
        places,
        'en',
      ),
    ).toBe('Lower Austria · Vienna');
  });

  it('uses only footprint states for a national park', () => {
    expect(wonderPlaceLine({ ...localWonder, kind: 'park' }, places, 'de', [vienna])).toBe('Wien');
  });
});
