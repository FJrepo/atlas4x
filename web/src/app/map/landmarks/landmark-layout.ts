import { labelFits, type ScreenArea } from '../place-labels';
import type { LandmarkTier } from './landmark-display';

/** Smallest hex width (CSS px) at which a tier appears. Tier 1 is always on. */
export const TIER_MIN_ZOOM: Readonly<Record<LandmarkTier, number>> = { 1: 0, 2: 18, 3: 40 };
/** Park names join at regional zoom, after the tier 2 landmarks. */
export const PARK_NAME_MIN_ZOOM = 14;

/**
 * Sprite height in CSS px: quick growth on the overview (about 46 px at a 1600 px wide fit, 24 px on
 * a phone), slower once the hexes are large, capped at MAX_SPRITE_HEIGHT.
 */
export const MIN_SPRITE_HEIGHT = 22;
export const MAX_SPRITE_HEIGHT = 80;
const TIER_SCALE: Readonly<Record<LandmarkTier, number>> = { 1: 1, 2: 0.86, 3: 0.68 };
/** Above this many device pixels the 160 px atlas replaces the 64 px one. */
export const LARGE_ATLAS_FROM = 72;

export function tierVisible(tier: LandmarkTier, zoom: number, minZoom?: number): boolean {
  return zoom >= (minZoom ?? TIER_MIN_ZOOM[tier]);
}

/** Display height of a sprite at `zoom` (CSS px per hex), rounded to whole pixels. */
export function landmarkHeight(zoom: number, tier: LandmarkTier, footprint = 1): number {
  const grown = zoom <= 12 ? 14 + 3 * zoom : 50 + 0.85 * (zoom - 12);
  const base = Math.min(MAX_SPRITE_HEIGHT, Math.max(MIN_SPRITE_HEIGHT, grown));
  return Math.round(base * TIER_SCALE[tier] * (footprint >= 3 ? 1.15 : 1));
}

/** The atlas to draw from for a display height at a device pixel ratio. */
export function atlasSize(height: number, resolution: number): 64 | 160 {
  return height * resolution > LARGE_ATLAS_FROM ? 160 : 64;
}

/** A sprite to place: its anchor on screen and its size and anchor offset in display pixels. */
export interface LandmarkCandidate {
  /** Screen position of the site (CSS px). */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The sprite pixel that sits on the site, scaled to the display size. */
  anchorX: number;
  anchorY: number;
  /** Placed first and kept even where it collides (the selected landmark). */
  forced?: boolean;
  /** Reserves the previous offset ahead of ordinary sprites when it fits in the area. */
  selected?: boolean;
  /** Previously visible and eligible for the smaller sprite collision margin. */
  retained?: boolean;
  /** Preserve curated tier priority when retaining visible candidates. */
  tier?: LandmarkTier;
  /** At narrow overview zoom, one placed sprite represents this municipality. */
  cluster?: string;
  /** May displace minor place labels (tier 1 and 2 landmarks). */
  displace?: boolean;
  /**
   * Offset (CSS px) from the site at which this sprite was drawn in the previous layout. Tried first and kept while it
   * is still free, so that opening the inspector, selecting or small view changes do not shuffle the sprites.
   */
  previous?: readonly [number, number];
  /**
   * Direction of the previous offset after a zoom change (offsets scale with the sprite, so the exact spot is not
   * reused): the site is tried first, then the free spot closest to this direction, so the sprite keeps its side.
   */
  direction?: readonly [number, number];
  maxDisplacement?: number;
  /** Checks the foot against the site tile, line barriers and ground footprints. */
  accepts?: (x: number, y: number) => boolean;
  /** In close views even a crowded site keeps its sprite. Overview still declutters overlapping sprites. */
  fallbackAtSite?: 'keep' | 'declutter';
}

export interface LandmarkPlacement<T extends LandmarkCandidate> {
  candidate: T;
  /** Where the anchor pixel is drawn: the site, or a small offset from it. */
  x: number;
  y: number;
  /** The opaque part of the sprite, for collisions and picking. */
  box: ScreenArea;
  /** Moved away from its site: a leader line and a site dot show where it belongs. */
  leader: boolean;
  /** Minor place labels (ids) that give way to this sprite. */
  displaced: string[];
}

/**
 * The opaque core of a sprite drawn with its anchor at (x, y): the sprites carry transparent
 * margins and a soft ground shadow, so the box is inset on each side.
 */
export function landmarkBox(candidate: LandmarkCandidate, x: number, y: number): ScreenArea {
  const left = x - candidate.anchorX;
  const top = y - candidate.anchorY;
  const { width, height } = candidate;
  return {
    left: left + width * 0.12,
    right: left + width * 0.88,
    top: top + height * 0.06,
    bottom: top + height * 0.9,
  };
}

/** Directions tried around the site, as unit vectors: up first (the sprite stands above its site). */
const DIRECTIONS: readonly (readonly [number, number])[] = [
  [0, -1],
  [Math.SQRT1_2, -Math.SQRT1_2],
  [-Math.SQRT1_2, -Math.SQRT1_2],
  [1, 0],
  [-1, 0],
  [Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [0, 1],
];
/** Ring radii, as fractions of the larger sprite side. */
const RINGS = [0.22, 0.45, 0.7, 0.95, 1.2];
/** Beyond this fraction of the sprite size, a leader line ties the sprite to its site. */
export const LEADER_FROM = 0.3;

/**
 * Anchor offsets in CSS px tried in order: on the site, then rings of growing radius around it, so a
 * label at the site keeps its place and the sprite moves to the nearest free spot.
 */
export function landmarkOffsets(
  candidate: Pick<LandmarkCandidate, 'width' | 'height' | 'direction' | 'maxDisplacement'>,
): [number, number][] {
  const size = Math.max(candidate.width, candidate.height);
  const offsets: [number, number][] = [[0, 0]];
  const { maxDisplacement } = candidate;
  if (maxDisplacement === 0) return offsets;
  const radii =
    maxDisplacement === undefined
      ? RINGS.map((ring) => ring * size)
      : [0.22, 0.43, 0.71, 1].map((ring) => ring * maxDisplacement);
  const ringed: { offset: [number, number]; score: number }[] = [];
  radii.forEach((radius, ringIndex) => {
    for (const direction of DIRECTIONS) {
      // With a previous direction, turning away costs like moving out by rings: a 90° turn equals one ring,
      // so a sprite prefers a slightly farther spot on its side over jumping to the other side.
      const turn = candidate.direction ? sideTurn(direction, candidate.direction) : 0;
      ringed.push({
        offset: [direction[0] * radius, direction[1] * radius],
        score: ringIndex + 2 * turn,
      });
    }
  });
  // Stable sort: without a direction this keeps the ring-by-ring order.
  ringed.sort((a, b) => a.score - b.score);
  for (const { offset } of ringed) offsets.push(offset);
  return offsets;
}

/** How far direction `a` turns away from `b`: 0 for the same side, 1 for the opposite side. */
export function sideTurn(a: readonly [number, number], b: readonly [number, number]): number {
  const diff = Math.abs(Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]));
  return Math.min(diff, 2 * Math.PI - diff) / Math.PI;
}

function overlaps(a: ScreenArea, b: ScreenArea): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/** Extra space between two sprites: a little air on the overview, more for large sprites. */
export function landmarkGap(height: number): number {
  return Math.round(2 + height * 0.08);
}

/** A minor place label (a small village): landmarks of tier 1 and 2 may displace it. */
export interface SoftObstacle {
  id: string;
  boxes: readonly ScreenArea[];
}

/**
 * Whether to force a selected landmark onto its site. A landmark already on the map can keep its previous
 * offset. Selecting a hidden landmark forces it onto its site while it remains selected, so it does not flicker.
 */
export function forcedSelection(
  key: string,
  selected: boolean,
  wasShown: boolean,
  sticky: Set<string>,
): boolean {
  if (!selected) return false;
  if (sticky.has(key) || !wasShown) {
    sticky.add(key);
    return true;
  }
  return false;
}

function isOffSite(candidate: LandmarkCandidate, x: number, y: number): boolean {
  return (
    Math.hypot(x - candidate.x, y - candidate.y) >
    (candidate.maxDisplacement === undefined
      ? LEADER_FROM * Math.max(candidate.width, candidate.height)
      : 0.1)
  );
}

/**
 * Places sprites in priority order (earlier wins) after the place labels: a sprite takes the first
 * offset whose box is inside `area` and clear of `obstacles` (banners, town labels, dots, map controls)
 * and of earlier sprites, or yields. A sprite that may `displace` minor labels takes the free offset
 * that covers the fewest of them (on the site when none), and those labels give way to it. Its own
 * site must stay clear of other sprites. Forced sprites go first and stay on their sites. Selected
 * sprites then reserve their previous offsets within the area, even if a label now occupies that spot.
 */
export function placeLandmarks<T extends LandmarkCandidate>(
  candidates: readonly T[],
  area: ScreenArea,
  obstacles: readonly ScreenArea[],
  gap = 2,
  minor: readonly SoftObstacle[] = [],
): LandmarkPlacement<T>[] {
  const retained = new Map<T, { x: number; y: number; box: ScreenArea }>();
  for (const candidate of candidates) {
    if (candidate.forced || !candidate.selected || !candidate.previous) continue;
    const x = candidate.x + candidate.previous[0];
    const y = candidate.y + candidate.previous[1];
    const box = landmarkBox(candidate, x, y);
    if (labelFits(box, area, []) && (!candidate.accepts || candidate.accepts(x, y)))
      retained.set(candidate, { x, y, box });
  }
  const ordinary = candidates.filter((candidate) => !candidate.forced && !retained.has(candidate));
  ordinary.sort(
    (a, b) => (a.tier ?? 1) - (b.tier ?? 1) || Number(!!b.retained) - Number(!!a.retained),
  );
  const ordered = [...candidates.filter(({ forced }) => forced), ...retained.keys(), ...ordinary];
  let soft = [...minor];
  const sprites: ScreenArea[] = [];
  const clusters = new Set<string>();
  const placed: LandmarkPlacement<T>[] = [];
  for (const candidate of ordered) {
    if (candidate.cluster && clusters.has(candidate.cluster) && !candidate.selected) continue;
    const previous = retained.get(candidate);
    let chosen: LandmarkPlacement<T> | null = null;
    let chosenCost = Infinity;
    const air = landmarkGap(candidate.height);
    const size = Math.max(candidate.width, candidate.height);
    const site = {
      left: candidate.x - 3,
      right: candidate.x + 3,
      top: candidate.y - 3,
      bottom: candidate.y + 3,
    };
    const covered = (box: ScreenArea) =>
      soft.filter(({ boxes }) => boxes.some((other) => overlaps(grow(box, gap), other)));
    if (candidate.forced) {
      const box = landmarkBox(candidate, candidate.x, candidate.y);
      chosen = { candidate, x: candidate.x, y: candidate.y, box, leader: false, displaced: [] };
    } else if (previous) {
      chosen = {
        candidate,
        ...previous,
        leader: isOffSite(candidate, previous.x, previous.y),
        displaced: candidate.displace ? covered(previous.box).map(({ id }) => id) : [],
      };
    } else if (candidate.retained || !sprites.some((box) => overlaps(box, site))) {
      const offsets = landmarkOffsets(candidate);
      for (const [dx, dy] of candidate.previous ? [candidate.previous, ...offsets] : offsets) {
        const x = candidate.x + dx;
        const y = candidate.y + dy;
        const box = landmarkBox(candidate, x, y);
        if (candidate.accepts && !candidate.accepts(x, y)) continue;
        if (candidate.accepts && isOffSite(candidate, x, y) && !labelFits(site, area, obstacles))
          continue;
        if (!labelFits(grow(box, gap), area, obstacles)) continue;
        // Retained sprites can use the transparent rim of their neighbour's image.
        const spriteMargin = candidate.retained ? -Math.min(3, air / 2) : air;
        if (sprites.some((other) => overlaps(grow(box, spriteMargin), other))) continue;
        const under = covered(box);
        if (under.length && !candidate.displace) continue;
        const kept =
          candidate.previous !== undefined &&
          dx === candidate.previous[0] &&
          dy === candidate.previous[1];
        // A covered village label weighs like moving two thirds of a sprite away from the site.
        // After a zoom change, switching sides weighs like covering one and a half village labels.
        const turn =
          candidate.direction && (dx !== 0 || dy !== 0)
            ? 1.5 * sideTurn([dx, dy], candidate.direction)
            : 0;
        const cost = under.length + (1.5 * Math.hypot(dx, dy)) / size + turn;
        if (!kept && cost >= chosenCost) continue;
        chosenCost = cost;
        chosen = {
          candidate,
          x,
          y,
          box,
          leader: isOffSite(candidate, x, y),
          displaced: under.map(({ id }) => id),
        };
        // The previous spot wins while it is free and hides no more village labels than staying on the site would.
        if (!under.length || kept) break;
      }
    }
    if (!chosen && candidate.fallbackAtSite) {
      const { x, y } = candidate;
      const box = landmarkBox(candidate, x, y);
      if (
        labelFits(box, area, []) &&
        (candidate.fallbackAtSite === 'keep' || !sprites.some((other) => overlaps(box, other)))
      ) {
        chosen = {
          candidate,
          x,
          y,
          box,
          leader: false,
          displaced: candidate.displace ? covered(box).map(({ id }) => id) : [],
        };
      }
    }
    if (!chosen) continue;
    if (chosen.displaced.length) {
      const gone = new Set(chosen.displaced);
      soft = soft.filter(({ id }) => !gone.has(id));
    }
    sprites.push(chosen.box);
    if (candidate.cluster) clusters.add(candidate.cluster);
    placed.push(chosen);
  }
  return placed;
}

/** Places text boxes (park names) centred on their points, or just above or below them. */
export function placeNames<T extends { x: number; y: number; width: number; height: number }>(
  names: readonly T[],
  area: ScreenArea,
  obstacles: readonly ScreenArea[],
  gap = 2,
): { name: T; x: number; y: number; box: ScreenArea }[] {
  const occupied = [...obstacles];
  const placed: { name: T; x: number; y: number; box: ScreenArea }[] = [];
  for (const name of names) {
    for (const dy of [0, -name.height, name.height]) {
      const x = name.x;
      const y = name.y + dy;
      const box = {
        left: x - name.width / 2,
        right: x + name.width / 2,
        top: y - name.height / 2,
        bottom: y + name.height / 2,
      };
      if (!labelFits(grow(box, gap), area, occupied)) continue;
      occupied.push(grow(box, gap));
      placed.push({ name, x, y, box });
      break;
    }
  }
  return placed;
}

export function grow(box: ScreenArea, by: number): ScreenArea {
  return { left: box.left - by, top: box.top - by, right: box.right + by, bottom: box.bottom + by };
}

export function inside(box: ScreenArea, x: number, y: number): boolean {
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

export { overlaps as boxesOverlap };
