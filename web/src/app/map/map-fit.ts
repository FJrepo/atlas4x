import { center, RADIUS, WIDTH, type Bbox, type Point } from '../core/grid/grid';
import type { TileIndex } from '../core/release/release';
import type { ScreenArea } from './place-labels';

export function coverageBounds(
  tiles: Pick<TileIndex, 'q' | 'r'>,
  fog: readonly boolean[] = [],
): Bbox | undefined {
  return tileBounds(tiles, tiles.q.keys(), fog);
}

export function tileBounds(
  tiles: Pick<TileIndex, 'q' | 'r'>,
  indices: Iterable<number>,
  fog: readonly boolean[] = [],
): Bbox | undefined {
  let left = Infinity;
  let right = -Infinity;
  let bottom = Infinity;
  let top = -Infinity;
  for (const index of indices) {
    if (fog[index]) continue;
    const [x, y] = center(tiles.q[index], tiles.r[index]);
    left = Math.min(left, x);
    right = Math.max(right, x);
    bottom = Math.min(bottom, y);
    top = Math.max(top, y);
  }
  if (left === Infinity) return undefined;
  return [left - WIDTH / 2, bottom - RADIUS, right + WIDTH / 2, top + RADIUS];
}

function freeAreas(area: ScreenArea, overlays: readonly ScreenArea[]): ScreenArea[] {
  let free = [area];
  for (const { left, top, right, bottom } of overlays) {
    free = free.flatMap((rect) => {
      if (right <= rect.left || left >= rect.right || bottom <= rect.top || top >= rect.bottom) {
        return [rect];
      }
      return [
        { ...rect, right: left },
        { ...rect, bottom: top },
        { ...rect, left: right },
        { ...rect, top: bottom },
      ].filter((part) => part.right > part.left && part.bottom > part.top);
    });
  }
  return free;
}

/** Centres relative to the coverage bounds, in screen-oriented hex units. */
export function fitHexes(
  tiles: Pick<TileIndex, 'q' | 'r'>,
  fog: readonly boolean[],
  [left, bottom, right, top]: Bbox,
): Point[] {
  const result: Point[] = [];
  for (let i = 0; i < tiles.q.length; i++) {
    if (fog[i]) continue;
    const [x, y] = center(tiles.q[i], tiles.r[i]);
    result.push([(x - (left + right) / 2) / WIDTH, ((bottom + top) / 2 - y) / WIDTH]);
  }
  return result;
}

/** The largest centred scale at or below the unobstructed fit. */
function clearZoom(
  area: ScreenArea,
  overlays: readonly ScreenArea[],
  zoom: number,
  width: number,
  height: number,
  hexes: readonly Point[],
): number {
  const centreX = (area.left + area.right) / 2;
  const centreY = (area.top + area.bottom) / 2;
  const blocked: { start: number; end: number }[] = [];
  for (const overlay of overlays) {
    const left = overlay.left - centreX;
    const right = overlay.right - centreX;
    const top = overlay.top - centreY;
    const bottom = overlay.bottom - centreY;
    if (
      left >= (width * zoom) / 2 ||
      right <= (-width * zoom) / 2 ||
      top >= (height * zoom) / 2 ||
      bottom <= (-height * zoom) / 2
    )
      continue;
    for (const [x, y] of hexes.length ? hexes : [[0, 0] as const]) {
      let start = 0;
      let end = Infinity;
      // Overlap requires both projected intervals to intersect. The hex interval scales
      // with zoom, so each separating axis restricts a single range of blocked scales.
      const intersect = (low: number, high: number, near: number, far: number) => {
        if (high > 0) start = Math.max(start, near / high);
        else if (high < 0) end = Math.min(end, near / high);
        else if (near >= 0) end = 0;
        if (low < 0) start = Math.max(start, far / low);
        else if (low > 0) end = Math.min(end, far / low);
        else if (far <= 0) end = 0;
      };
      const halfWidth = hexes.length ? 0.5 : width / 2;
      const halfHeight = hexes.length ? RADIUS / WIDTH : height / 2;
      intersect(x - halfWidth, x + halfWidth, left, right);
      intersect(y - halfHeight, y + halfHeight, top, bottom);
      if (hexes.length && start < zoom && start < end) {
        const slope = Math.sqrt(3);
        intersect(x + slope * y - 1, x + slope * y + 1, left + slope * top, right + slope * bottom);
        intersect(x - slope * y - 1, x - slope * y + 1, left - slope * bottom, right - slope * top);
      }
      if (start < zoom && start < end) blocked.push({ start, end });
    }
  }
  // Work down from the fitted scale, skipping every interval that would cover a hex.
  blocked.sort((a, b) => b.end - a.end);
  for (const { start, end } of blocked) {
    if (start < zoom && zoom < end) zoom = start;
  }
  return zoom;
}

export function mapFit(
  area: ScreenArea,
  overlays: readonly ScreenArea[],
  worldWidth: number,
  worldHeight: number,
  hexes: readonly Point[] = [],
): { area: ScreenArea; zoom: number } {
  function fit(rect: ScreenArea) {
    const width = Math.max(1, rect.right - rect.left);
    const height = Math.max(1, rect.bottom - rect.top);
    // The phone overview is width-limited. Size its inset from the width so the same
    // coverage keeps its scale as the Explorer sheet changes the height of the map.
    const phoneFitsWidth =
      area.right - area.left <= 640 && width / worldWidth <= height / worldHeight;
    const padding = Math.min(32, 0.075 * (phoneFitsWidth ? width : Math.min(width, height)));
    const zoom = Math.min((width - padding) / worldWidth, (height - padding) / worldHeight);
    return { area: rect, zoom };
  }
  const initial = fit(area);
  const zoom = clearZoom(area, overlays, initial.zoom, worldWidth, worldHeight, hexes);
  if (zoom > 0) return { area, zoom };

  // When a control covers the workspace centre, fit in an unobstructed rectangle instead.
  const centreDistance = (rect: ScreenArea) =>
    Math.hypot(
      rect.left + rect.right - area.left - area.right,
      rect.top + rect.bottom - area.top - area.bottom,
    );
  const fits = freeAreas(area, overlays).map(fit);
  return fits.length
    ? fits.reduce((best, next) => {
        if (next.zoom > best.zoom) return next;
        if (next.zoom === best.zoom && centreDistance(next.area) < centreDistance(best.area))
          return next;
        return best;
      })
    : initial;
}

/** Smallest translation that puts the whole selected hex and its margin in clear space. */
export interface LandmarkClearance {
  readonly area: ScreenArea;
  /** Sprite edges in CSS pixels relative to the selected hex centre. */
  readonly footprint: ScreenArea;
}

export function revealOffset(
  point: Point,
  zoom: number,
  area: ScreenArea,
  overlays: readonly ScreenArea[],
  landmark?: LandmarkClearance,
): Point {
  const [x, y] = point;
  const insetX = Math.min(zoom / 2 + 5, (area.right - area.left) / 2);
  const insetY = Math.min((zoom * RADIUS) / WIDTH + 5, (area.bottom - area.top) / 2);
  const hex = { left: -insetX, right: insetX, top: -insetY, bottom: insetY };
  const inner = {
    left: area.left + insetX,
    right: area.right - insetX,
    top: area.top + insetY,
    bottom: area.bottom - insetY,
  };
  if (landmark) {
    const { area: spriteArea, footprint } = landmark;
    inner.left = Math.max(inner.left, spriteArea.left - footprint.left);
    inner.right = Math.min(inner.right, spriteArea.right - footprint.right);
    inner.top = Math.max(inner.top, spriteArea.top - footprint.top);
    inner.bottom = Math.min(inner.bottom, spriteArea.bottom - footprint.bottom);
  }
  // Expand each overlay by the two footprints separately so the gap between them stays usable.
  const exclude = (overlay: ScreenArea, footprint: ScreenArea) => ({
    left: overlay.left - footprint.right,
    right: overlay.right - footprint.left,
    top: overlay.top - footprint.bottom,
    bottom: overlay.bottom - footprint.top,
  });
  const blockers = overlays.flatMap((overlay) =>
    landmark
      ? [exclude(overlay, hex), exclude(overlay, landmark.footprint)]
      : [exclude(overlay, hex)],
  );
  const free =
    inner.left <= inner.right && inner.top <= inner.bottom ? freeAreas(inner, blockers) : [];
  if (!free.length && landmark) return revealOffset(point, zoom, area, overlays);
  let best: Point = [0, 0];
  let distance = Infinity;
  for (const rect of free) {
    const dx = Math.max(rect.left, Math.min(rect.right, x)) - x;
    const dy = Math.max(rect.top, Math.min(rect.bottom, y)) - y;
    const length = Math.hypot(dx, dy);
    if (length === 0) return [0, 0];
    if (length < distance) {
      best = [dx, dy];
      distance = length;
    }
  }
  return best;
}
