import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import manifest from '../../../assets/landmarks/landmarks.json';
import type { WonderFeature } from '../../core/release/wonder-features';
import {
  KIND_FALLBACK,
  LANDMARK_DISPLAY,
  LANDMARK_SPRITES,
  SITE_SPRITES,
  landmarkDisplay,
  landmarkSites,
  parkSites,
} from './landmark-display';

const releases = resolve('../data/releases');
const aliases = resolve(releases, 'aliases.json');
const at: string | undefined = existsSync(aliases)
  ? JSON.parse(readFileSync(aliases, 'utf8')).at
  : undefined;
const wonderFile = at ? resolve(releases, at, 'tiles/wonder-features.json') : '';
const curation = resolve('../docs/landmark-curation.md');

function wonder(id: string, kind: WonderFeature['kind'], tiles: number[] = [1]): WonderFeature {
  return {
    id,
    kind,
    name: { de: id, en: id },
    sources: ['test'],
    sites: tiles.map((tile, index) => ({
      id: `${id}-${index}`,
      name: { de: `${id} ${index}`, en: `${id} ${index}` },
      tile,
      x: 4_500_000 + index,
      y: 2_700_000,
      municipalities: ['AT:gem:2026:1'],
    })),
  };
}

describe('landmark display table', () => {
  it('uses only sprites of the atlas manifest', () => {
    const atlas = new Set(Object.keys(manifest.sprites));
    expect(new Set(LANDMARK_SPRITES)).toEqual(atlas);
    const used = [
      ...Object.values(LANDMARK_DISPLAY).map(({ sprite }) => sprite),
      ...Object.values(SITE_SPRITES),
      ...Object.values(KIND_FALLBACK).map(({ sprite }) => sprite),
    ].filter((sprite) => sprite !== null);
    for (const sprite of used) expect(atlas.has(sprite!)).toBe(true);
  });

  it('points every borrowed entry at a drawn landmark', () => {
    for (const [id, { drawnBy }] of Object.entries(LANDMARK_DISPLAY)) {
      if (!drawnBy) continue;
      expect(LANDMARK_DISPLAY[drawnBy]?.sprite, id).toBeTruthy();
    }
  });

  it('keeps about 15–20 sprites for the overview', () => {
    const tierOne = Object.values(LANDMARK_DISPLAY).filter(
      ({ sprite, tier }) => sprite && tier === 1,
    );
    expect(tierOne.length).toBeGreaterThanOrEqual(15);
    expect(tierOne.length).toBeLessThanOrEqual(20);
  });

  it('draws national parks as areas, not sprites', () => {
    const parks = Object.entries(LANDMARK_DISPLAY).filter(([id]) => id.startsWith('park-'));
    expect(parks).toHaveLength(6);
    for (const [, display] of parks) expect(display.sprite).toBeNull();
  });

  it('falls back to the generic sprite of the kind for unknown wonders, below the overview', () => {
    const unknown = landmarkDisplay({ id: 'curated-new-place', kind: 'curated' });
    expect(unknown).toMatchObject({ sprite: 'old-town', fallback: true });
    expect(unknown.tier).toBeGreaterThan(1);
    expect(landmarkDisplay({ id: 'largest-cave', kind: 'peak' })).toMatchObject({ sprite: 'peak' });
    expect(landmarkDisplay({ id: 'park-new', kind: 'park' }).sprite).toBeNull();
    // Known entries rank ahead of every fallback.
    expect(landmarkDisplay({ id: 'curated-schattenburg', kind: 'curated' }).rank).toBeLessThan(
      unknown.rank,
    );
  });

  it.skipIf(!existsSync(curation))('follows the tiers of docs/landmark-curation.md', () => {
    const rows = readFileSync(curation, 'utf8')
      .split('\n')
      .map((line) => /^\| `([a-z0-9-]+)` \|[^|]+\|[^|]+\|[^|]+\| (\d) \|/.exec(line))
      .filter((match) => match !== null);
    expect(rows.length).toBeGreaterThanOrEqual(48);
    for (const [, id, tier] of rows) {
      // Großglockner is merged into the `highest-peak` wonder (WonderFacts.mergeCurated).
      const key = id === 'grossglockner' ? 'highest-peak' : `curated-${id}`;
      const display = LANDMARK_DISPLAY[key];
      expect(display, key).toBeDefined();
      const drawn = display.drawnBy ? LANDMARK_DISPLAY[display.drawnBy] : display;
      expect(drawn.tier, key).toBe(Number(tier));
    }
  });

  it.skipIf(!existsSync(curation))('draws each curated type with its dedicated sprite', () => {
    const dedicated: Record<string, string> = {
      palace: 'palace',
      cave: 'cave',
      road: 'pass-road',
      'road-tunnel': 'pass-road',
      bridge: 'bridge',
      'railway-viaduct': 'bridge',
      'ski-jump': 'ski-jump',
    };
    const rows = readFileSync(curation, 'utf8')
      .split('\n')
      .map((line) => /^\| `([a-z0-9-]+)` \|[^|]+\|[^|]+\| ([a-z-]+) \|/.exec(line))
      .filter((match): match is RegExpExecArray => match !== null && match[2] in dedicated);
    expect(rows.length).toBeGreaterThanOrEqual(10);
    for (const [, id, type] of rows) {
      expect(LANDMARK_DISPLAY[`curated-${id}`]?.sprite, id).toBe(dedicated[type]);
    }
  });

  it('gives Zwentendorf, the Semmering Railway and the palaces their dedicated sprites', () => {
    expect(LANDMARK_DISPLAY['curated-zwentendorf'].sprite).toBe('zwentendorf');
    expect(LANDMARK_DISPLAY['unesco-785'].sprite).toBe('bridge');
    expect(LANDMARK_DISPLAY['unesco-786'].sprite).toBe('palace');
    expect(SITE_SPRITES['931ter-002']).toBe('palace');
  });

  it.skipIf(!existsSync(wonderFile))('covers every wonder of the installed Austria release', () => {
    const wonders: WonderFeature[] = JSON.parse(readFileSync(wonderFile, 'utf8'));
    const missing = wonders.filter(({ id }) => !(id in LANDMARK_DISPLAY)).map(({ id }) => id);
    expect(missing).toEqual([]);
    const sites = landmarkSites(wonders);
    expect(new Set(sites.map(({ key }) => key)).size).toBe(sites.length);
    expect(sites.filter(({ tier }) => tier === 1).length).toBeGreaterThanOrEqual(15);
    expect(parkSites(wonders)).toHaveLength(6);
  });
});

describe('landmarkSites', () => {
  it('draws the historic centres and Schönbrunn when their replacement wonders are absent', () => {
    const older = ['unesco-1033', 'unesco-784', 'unesco-786'].map((id) => wonder(id, 'unesco'));
    expect(landmarkSites(older).map(({ sprite }) => sprite)).toEqual([
      'old-town',
      'old-town',
      'palace',
    ]);
    const newer = ['curated-stephansdom', 'curated-hohensalzburg', 'curated-schoenbrunn'].map(
      (id) => wonder(id, 'curated'),
    );
    expect(landmarkSites([...older, ...newer]).map(({ wonderId }) => wonderId)).toEqual(
      newer.map(({ id }) => id),
    );
  });

  it('orders by tier and table rank and gives a serial property one sprite per tile', () => {
    const sites = landmarkSites([
      wonder('unesco-1608ter', 'unesco', [5, 5, 6]),
      wonder('curated-stephansdom', 'curated'),
      wonder('curated-achensee', 'curated'),
      wonder('unesco-1033', 'unesco'),
      wonder('park-gesause', 'park'),
      wonder('highest-peak', 'peak'),
    ]);
    expect(sites.map(({ key }) => key)).toEqual([
      'highest-peak',
      'curated-stephansdom',
      'curated-achensee',
      'unesco-1608ter@5',
      'unesco-1608ter@6',
    ]);
    expect(sites[0]).toMatchObject({
      sprite: 'grossglockner',
      tier: 1,
      point: [4_500_000, 2_700_000],
    });
    expect(sites[3]).toMatchObject({ sprite: 'castle', tier: 3, minZoom: 100 });
    expect(sites[3].name.en).toBe('unesco-1608ter 0');
  });

  it('uses a site sprite override for a serial component', () => {
    const graz = wonder('unesco-931ter', 'unesco', [2, 3]);
    graz.sites[1].id = '931ter-002';
    expect(landmarkSites([graz]).map(({ sprite }) => sprite)).toEqual(['old-town', 'palace']);
  });
});
