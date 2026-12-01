/**
 * Where yield pips go inside a hex (screen pixels). Pure functions, shared by the Pixi layer and tests.
 * See docs/map-palettes.md#yields-web for the zoom thresholds and sizes.
 */
import type { ScreenArea } from './place-labels';

/** A single yield's pips fade in from this hex width (CSS px per hex) ... */
export const PIP_MIN_HEX_PX = 34;
/** ... and are fully opaque from this width. */
export const PIP_FULL_HEX_PX = 42;
/** The total view's per-yield badges need larger hexes. */
export const BADGE_MIN_HEX_PX = 60;
/** Tokens per row. */
const COLUMNS = 3;
/**
 * Half height of the band a split cluster keeps free around the hex middle: a label dot sits at the
 * middle of its municipality's anchor hex, and the label text beside it is about 20 px tall with its halo.
 */
export const LABEL_BAND = 12;

/** Pip diameter: a quarter of the hex width, at least 9 and at most 20 px. */
export function pipSize(zoom: number): number {
  return Math.round(Math.max(9, Math.min(20, zoom * 0.25)));
}

/** Badge cell (token plus count) for the total view: at least 14 and at most 22 px. */
export function badgeSize(zoom: number): number {
  return Math.round(Math.max(14, Math.min(22, zoom * 0.22)));
}

export function pipGap(size: number): number {
  return Math.max(1, Math.round(size * 0.12));
}

export function pipAlpha(zoom: number): number {
  return Math.max(0, Math.min(1, (zoom - PIP_MIN_HEX_PX) / (PIP_FULL_HEX_PX - PIP_MIN_HEX_PX)));
}

/**
 * Rows of a compact cluster: one row up to two, then two rows with the fuller row on top
 * (3 → 2 + 1, 4 → 2 + 2, 5 → 3 + 2, 6 → 3 + 3).
 */
export function clusterRows(count: number): number[] {
  if (count <= 0) return [];
  if (count <= 2) return [count];
  const top = Math.min(COLUMNS, Math.ceil(count / 2));
  return [top, count - top];
}

function row(columns: number, dy: number, step: number): [number, number][] {
  return Array.from({ length: columns }, (_, column) => [(column - (columns - 1) / 2) * step, dy]);
}

/** Centre offsets of a compact cluster of `count` tokens around its centre. */
export function clusterOffsets(count: number, size: number): [number, number][] {
  const step = size + pipGap(size);
  const rows = clusterRows(count);
  return rows.flatMap((columns, index) =>
    row(columns, (index - (rows.length - 1) / 2) * step, step),
  );
}

/**
 * A split cluster: tokens above and below the label band in the hex middle, the fuller row below
 * (1 → 0 + 1, 3 → 1 + 2, 6 → 3 + 3).
 */
export function splitOffsets(count: number, size: number): [number, number][] {
  const step = size + pipGap(size);
  const above = Math.floor(count / 2);
  const dy = LABEL_BAND + pipGap(size) + size / 2;
  return [...row(above, -dy, step), ...row(count - above, dy, step)];
}

/** The box covered by a cluster centred at (x, y), padded by one pixel. */
export function clusterBox(
  x: number,
  y: number,
  offsets: readonly [number, number][],
  size: number,
): ScreenArea {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  const half = size / 2 + 1;
  for (const [dx, dy] of offsets) {
    left = Math.min(left, x + dx - half);
    right = Math.max(right, x + dx + half);
    top = Math.min(top, y + dy - half);
    bottom = Math.max(bottom, y + dy + half);
  }
  return { left, top, right, bottom };
}

export function overlaps(a: ScreenArea, b: ScreenArea): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

const BUCKET = 64;

/** Boxes bucketed on a 64 px grid, so each candidate tests only nearby boxes. */
export class BoxIndex<T extends ScreenArea = ScreenArea> {
  private readonly buckets = new Map<number, T[]>();

  constructor(boxes: readonly T[]) {
    for (const box of boxes) {
      this.cells(box, (key) => {
        const bucket = this.buckets.get(key);
        if (bucket) bucket.push(box);
        else this.buckets.set(key, [box]);
      });
    }
  }

  hits(box: ScreenArea): boolean {
    let hit = false;
    this.cells(box, (key) => {
      if (!hit) hit = this.buckets.get(key)?.some((other) => overlaps(box, other)) ?? false;
    });
    return hit;
  }

  /** Every indexed box overlapping `box` (each once). */
  overlapping(box: ScreenArea): T[] {
    const found = new Set<T>();
    this.cells(box, (key) => {
      for (const other of this.buckets.get(key) ?? []) if (overlaps(box, other)) found.add(other);
    });
    return [...found];
  }

  private cells(box: ScreenArea, visit: (key: number) => void): void {
    const left = Math.floor(box.left / BUCKET);
    const right = Math.floor(box.right / BUCKET);
    const top = Math.floor(box.top / BUCKET);
    const bottom = Math.floor(box.bottom / BUCKET);
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) visit(y * 65_536 + x);
    }
  }
}

function inside(box: ScreenArea, area: ScreenArea): boolean {
  return (
    box.left >= area.left &&
    box.right <= area.right &&
    box.top >= area.top &&
    box.bottom <= area.bottom
  );
}

/** Whether a point (relative to the hex centre, screen px) lies in the pointy-top hex of width `zoom`. */
export function insideHex(dx: number, dy: number, zoom: number): boolean {
  const half = zoom / 2;
  const radius = zoom / Math.sqrt(3);
  const x = Math.abs(dx);
  return x <= half && Math.abs(dy) <= radius - x / Math.sqrt(3);
}

/** Whether a box (relative to the hex centre) lies in the hex, with one pixel of slack for the halo. */
export function boxInHex(box: ScreenArea, zoom: number): boolean {
  const slack = 1;
  return [
    [box.left + slack, box.top + slack],
    [box.right - slack, box.top + slack],
    [box.right - slack, box.bottom - slack],
    [box.left + slack, box.bottom - slack],
  ].every(([px, py]) => insideHex(px, py, zoom));
}

/**
 * A candidate arrangement: token offsets from the hex centre, the box around all tokens and one box per
 * row (relative to the centre). Obstacles are tested per row, so a split cluster leaves its band free.
 */
export interface ClusterLayout {
  offsets: [number, number][];
  box: ScreenArea;
  rows: ScreenArea[];
}

function rowBoxes(offsets: readonly [number, number][], size: number): ScreenArea[] {
  const rows = new Map<number, [number, number][]>();
  for (const offset of offsets) rows.set(offset[1], [...(rows.get(offset[1]) ?? []), offset]);
  return [...rows.values()].map((tokens) => clusterBox(0, 0, tokens, size));
}

/**
 * Candidate arrangements inside a hex, in order of preference: the compact cluster in the middle, the
 * split cluster around the label band, then the compact cluster below, above and sideways. Only
 * arrangements that fit inside the hex are kept.
 */
export function clusterLayouts(count: number, size: number, zoom: number): ClusterLayout[] {
  const compact = clusterOffsets(count, size);
  const compactBox = clusterBox(0, 0, compact, size);
  const vertical = (compactBox.bottom - compactBox.top) / 2 + LABEL_BAND + 1;
  const shifted = (dx: number, dy: number) =>
    compact.map(([x, y]) => [x + dx, y + dy] as [number, number]);
  const candidates = [
    compact,
    splitOffsets(count, size),
    shifted(0, vertical),
    shifted(0, -vertical),
  ];
  for (const sideways of [0.2, 0.3]) {
    for (const dy of [0, vertical, -vertical]) {
      candidates.push(shifted(-zoom * sideways, dy), shifted(zoom * sideways, dy));
    }
  }
  return candidates
    .map((offsets) => ({
      offsets,
      box: clusterBox(0, 0, offsets, size),
      rows: rowBoxes(offsets, size),
    }))
    .filter(({ box }) => boxInHex(box, zoom));
}

const moved = (box: ScreenArea, x: number, y: number): ScreenArea => ({
  left: box.left + x,
  right: box.right + x,
  top: box.top + y,
  bottom: box.bottom + y,
});

/**
 * The first arrangement at hex centre (x, y) that lies in `area` and none of whose rows is `blocked`;
 * `null` when every one is taken (the hex then shows no pips; its fill and the inspector still carry
 * the value). Returns the screen boxes of the chosen rows.
 */
export function placeCluster(
  x: number,
  y: number,
  layouts: readonly ClusterLayout[],
  area: ScreenArea,
  blocked: (box: ScreenArea) => boolean,
): { layout: ClusterLayout; rows: ScreenArea[] } | null {
  for (const layout of layouts) {
    if (!inside(moved(layout.box, x, y), area)) continue;
    const rows = layout.rows.map((box) => moved(box, x, y));
    if (!rows.some(blocked)) return { layout, rows };
  }
  return null;
}
