import { describe, expect, it } from 'vitest';
import {
  labelDistrict,
  labelRegion,
  labelTier,
  rankLabels,
  regionalOrder,
  type LabelCandidate,
} from './label-priority';
import { indexPlaces } from './places';
import type { AdminUnit, Release } from './release';

const unit = (
  id: string,
  iso: string,
  level: AdminUnit['level'],
  code: string,
  ...parents: string[]
) => ({ id, iso, level, code, parents });

describe('label priority (parity with LabelPriority.java)', () => {
  it('puts region winners first, then the rest by population', () => {
    const candidates: LabelCandidate[] = [
      { id: 'v1', name: 'Village A', region: 'state:B', population: 16_000 },
      { id: 'w', name: 'Wien', region: 'state:W', population: 2_000_000 },
      { id: 'e', name: 'Eisenstadt', region: 'state:B', population: 15_500 },
      { id: 'v2', name: 'Village B', region: 'state:B', population: 16_000 },
      { id: 'd', name: 'Dornbirn', region: 'state:V', population: 51_000 },
      { id: 'b', name: 'Bregenz', region: 'state:V', population: 29_000 },
      { id: 'g', name: 'Graz', region: 'state:S', population: 300_000 },
      { id: 'x', name: 'Neighbour', region: null, population: 80_000 },
    ];
    const ranked = rankLabels(candidates);
    expect(ranked.map(({ candidate }) => candidate.name)).toEqual([
      'Wien',
      'Graz',
      'Dornbirn',
      'Village A',
      'Neighbour',
      'Bregenz',
      'Village B',
      'Eisenstadt',
    ]);
    expect(ranked.map(({ regionWinner }) => regionWinner)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
  });

  it('lets the region capital beat larger villages elsewhere and tiers it as a winner', () => {
    const ranked = rankLabels([
      { id: 'v', name: 'Village', region: null, population: 30_000 },
      { id: 'e', name: 'Eisenstadt', region: 'state:B', population: 15_500 },
      { id: 's', name: 'Small', region: 'state:B', population: 3_000 },
    ]);
    expect(ranked[0].candidate.name).toBe('Eisenstadt');
    expect(ranked[0].tier).toBe(2);
    expect(ranked[2].tier).toBe(6);
  });

  it('styles the metropolis, region and district winners, then towns by population', () => {
    expect(labelTier(2_000_000, true, true)).toBe(1);
    expect(labelTier(15_000, true, true)).toBe(2);
    expect(labelTier(8_000, false, true)).toBe(3);
    expect(labelTier(20_000, false, false)).toBe(4);
    expect(labelTier(19_999, false, false)).toBe(5);
    expect(labelTier(9_999, false, false)).toBe(6);
  });

  it('derives regions from states, then NUTS 2, then the country', () => {
    const state = unit('AT:state:1', 'AT', 'state', '1');
    const nuts = unit('AT:nuts3:AT112', 'AT', 'nuts3', 'AT112');
    const district = unit('AT:bez:101', 'AT', 'district', '101', state.id, nuts.id);
    const eisenstadt = unit('AT:gem:10101', 'AT', 'municipality', '10101', district.id, nuts.id);
    const nutsOnly = unit('XX:gem:1', 'AT', 'municipality', '1', nuts.id);
    const vaduz = unit('LI:gem:7001', 'LI', 'municipality', '7001');
    const canton = unit('CH:canton:18', 'CH', 'state', '18');
    const chur = unit('CH:gem:3901', 'CH', 'municipality', '3901', canton.id);
    const cycleA = unit('a', 'AT', 'district', 'a', 'b');
    const cycleB = unit('b', 'AT', 'district', 'b', 'a');
    const cyclic = unit('m', 'AT', 'municipality', 'm', 'a');
    const all = [state, nuts, district, eisenstadt, nutsOnly, vaduz, canton, chur, cycleA, cycleB];
    const byId = new Map(all.map((u) => [u.id, u]));
    const full = new Set(['AT', 'LI']);
    expect(labelRegion(eisenstadt, byId, full)).toBe('state:AT:state:1');
    expect(labelRegion(nutsOnly, byId, full)).toBe('nuts2:AT11');
    expect(labelRegion(vaduz, byId, full)).toBe('country:LI');
    expect(labelRegion(chur, byId, full)).toBeNull();
    expect(labelRegion(chur, byId, new Set(['CH']))).toBe('state:CH:canton:18');
    expect(labelRegion(cyclic, byId, full)).toBe('country:AT');
  });

  it('puts district winners right after the region winners in regional views', () => {
    const ranked = rankLabels([
      {
        id: 'i',
        name: 'Innsbruck',
        region: 'state:T',
        district: 'district:I',
        population: 130_000,
      },
      { id: 'h', name: 'Hall', region: 'state:T', district: 'district:IL', population: 14_000 },
      { id: 't', name: 'Telfs', region: 'state:T', district: 'district:IL', population: 16_000 },
      { id: 'w', name: 'Wattens', region: 'state:T', district: 'district:IL', population: 8_000 },
      { id: 'k', name: 'Kitzbuehel', region: 'state:T', district: 'district:K', population: 8_200 },
      { id: 'j', name: 'St. Johann', region: 'state:T', district: 'district:K', population: 9_700 },
      { id: 'r', name: 'Reutte', region: 'state:T', district: 'district:R', population: 6_800 },
    ]);
    const names = (labels: typeof ranked) => labels.map(({ candidate }) => candidate.name);
    expect(names(ranked)).toEqual([
      'Innsbruck',
      'Telfs',
      'Hall',
      'St. Johann',
      'Kitzbuehel',
      'Wattens',
      'Reutte',
    ]);
    expect(names(regionalOrder(ranked))).toEqual([
      'Innsbruck',
      'Telfs',
      'St. Johann',
      'Reutte',
      'Hall',
      'Kitzbuehel',
      'Wattens',
    ]);
  });

  it('derives districts from district ancestors, then NUTS 3 (parity with LabelPriority.district)', () => {
    const state = unit('AT:state:7', 'AT', 'state', '7');
    const nuts = unit('AT:nuts3:AT335', 'AT', 'nuts3', 'AT335');
    const district = unit('AT:bez:704', 'AT', 'district', '704', state.id, nuts.id);
    const town = unit('AT:gem:70411', 'AT', 'municipality', '70411', nuts.id, district.id);
    const nutsOnly = unit('AT:gem:x', 'AT', 'municipality', 'x', nuts.id);
    const loose = unit('AT:gem:y', 'AT', 'municipality', 'y', state.id);
    const foreign = unit('CH:gem:1', 'CH', 'municipality', '1', district.id);
    const byId = new Map(
      [state, nuts, district, town, nutsOnly, loose, foreign].map((u) => [u.id, u]),
    );
    const full = new Set(['AT']);
    expect(labelDistrict(town, byId, full)).toBe('district:AT:bez:704');
    expect(labelDistrict(nutsOnly, byId, full)).toBe('nuts3:AT:nuts3:AT335');
    expect(labelDistrict(loose, byId, full)).toBeNull();
    expect(labelDistrict(foreign, byId, full)).toBeNull();
  });

  it('orders the municipality labels of a release by region winners and carries their tiers', () => {
    const release = {
      manifest: {
        countries: [
          { iso: 'AT', role: 'full' },
          { iso: 'CH', role: 'fog' },
        ],
      },
      units: [
        { ...unit('AT:state:1', 'AT', 'state', '1'), name: 'Burgenland', tile: 0 },
        { ...unit('AT:state:8', 'AT', 'state', '8'), name: 'Vorarlberg', tile: 1 },
        { ...unit('AT:state:7', 'AT', 'state', '7'), name: 'Tirol', tile: null },
        { ...unit('AT:bez:8', 'AT', 'district', '8', 'AT:state:8'), name: 'Bludenz', tile: 2 },
        { ...unit('AT:bez:7', 'AT', 'district', '7', 'AT:state:7'), name: 'Landeck', tile: null },
        { ...unit('s', 'AT', 'municipality', 's', 'AT:bez:7'), name: 'St. Anton', tile: 4 },
        { ...unit('b', 'AT', 'municipality', 'b', 'AT:bez:8'), name: 'Bludenz', tile: 5 },
        { ...unit('e', 'AT', 'municipality', 'e', 'AT:state:1'), name: 'Eisenstadt', tile: 0 },
        { ...unit('d', 'AT', 'municipality', 'd', 'AT:state:8'), name: 'Dornbirn', tile: 1 },
        { ...unit('h', 'AT', 'municipality', 'h', 'AT:state:8'), name: 'Hohenems', tile: 2 },
        { ...unit('c', 'CH', 'municipality', 'c'), name: 'St. Gallen', tile: 3 },
      ],
      fragments: {
        tile: [0, 1, 2, 3, 4, 5],
        unit: ['e', 'd', 'h', 'c', 's', 'b'],
        areaShare: [1, 1, 1, 1, 1, 1],
        popWeight: [1, 1, 1, 1, 1, 1],
        pop: [15_500, 51_000, 17_000, 75_000, 2_500, 15_000],
      },
      tiles: { count: 6, q: Int32Array.of(0, 1, 2, 3, 4, 5), r: Int32Array.of(0, 0, 0, 0, 0, 0) },
    } as unknown as Release;
    const { labels, places } = indexPlaces(release);
    expect(labels.map(({ name, tier }) => [name, tier])).toEqual([
      ['Dornbirn', 2],
      ['Eisenstadt', 2],
      ['Hohenems', 5],
      ['Bludenz', 3],
      ['St. Anton', 6],
    ]);
    expect(places.some(({ name }) => name === 'St. Gallen')).toBe(true);
  });
});
