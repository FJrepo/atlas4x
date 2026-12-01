export const REGIONAL_MIN_HEX_PX = 14;
export const LABEL_BACKPLATE_MIN_HEX_PX = 40;
export const NARROW_MAP_PX = 640;

/** Overview names need extra breathing room on narrow screens. */
export function overviewLabelClearance(zoom: number, screenWidth: number): number {
  return zoom < REGIONAL_MIN_HEX_PX && screenWidth <= NARROW_MAP_PX ? 12 : 0;
}

/** Population ranks the reveals within each range, with a head start for district seats and landmarks. */
export function municipalityLabelMinZoom({
  overview,
  tier,
  population,
  landmark,
}: {
  overview: boolean;
  tier: number;
  population: number;
  landmark?: boolean;
}): number {
  if (overview) return 0;
  if (tier <= 5) {
    const largest = tier <= 3 ? 60_000 : 20_000;
    return REGIONAL_MIN_HEX_PX + (tier <= 3 ? 10 : 26) * (1 - Math.min(1, population / largest));
  }
  return (
    27 + 69 * (1 - Math.sqrt(Math.min(1, Math.max(0, population) / 10_000))) - (landmark ? 9 : 0)
  );
}

export interface ScreenArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PlaceLabelTarget {
  id: string;
  name: string;
  tile: number;
  text: ScreenArea;
  chips?: readonly ScreenArea[];
  readings?: readonly string[];
  dot: { x: number; y: number; radius: number };
}

export function placeTargetContains(
  { text, chips, dot }: PlaceLabelTarget,
  x: number,
  y: number,
): boolean {
  const inside = ({ left, right, top, bottom }: ScreenArea) =>
    x >= left && x <= right && y >= top && y <= bottom;
  return (
    inside(text) || Math.hypot(x - dot.x, y - dot.y) <= dot.radius || (chips?.some(inside) ?? false)
  );
}

/** A label to place: its dot (anchor) and the size of its text box, in screen pixels. */
export interface LabelCandidate {
  /** Dot centre: the municipality's most populous tile. */
  x: number;
  y: number;
  /** Text box including its halo padding. */
  width: number;
  height: number;
  /** Dot radius. */
  radius: number;
  /** Region or district winner, or a larger town: other labels avoid covering its dot more strongly. */
  priority?: boolean;
  /** Width of one character in the label's font. */
  rowGap?: number;
  /** Additional clearance between visible name boxes on narrow overviews. */
  textClearance?: number;
  /** A background plate fills the text box, so its diagonals need extra room at the dot. */
  backplate?: boolean;
  /** Extra horizontal/vertical reach for a close city banner beside a roof cluster. */
  artGap?: number;
}

export interface Placement<T extends LabelCandidate> {
  label: T;
  /** Centre of the text box. */
  textX: number;
  textY: number;
}

/** Placement costs, as in `MapRenderer.java`: position order, water under the text, dots of later labels. */
const SIDE_COST = 0.01;
const WATER_COST = 3;
const PRIORITY_DOT_COST = 20;
const DOT_COST = 1;
const DOT_DECAY = 20;

/**
 * Weight of covering a later label's dot: winners and larger towns weigh more, and the weight decays
 * with the distance in the priority order, so the next important town keeps its space.
 */
function dotWeight(other: LabelCandidate, distance: number): number {
  return ((other.priority ? PRIORITY_DOT_COST : DOT_COST) * DOT_DECAY) / (DOT_DECAY + distance);
}

function overlaps(a: ScreenArea, b: ScreenArea): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/** Box of `width` × `height` centred on (x, y), grown by `gap` on every side. */
export function labelBox(
  x: number,
  y: number,
  width: number,
  height: number,
  gap: number,
): ScreenArea {
  const dx = width / 2 + gap;
  const dy = height / 2 + gap;
  return { left: x - dx, top: y - dy, right: x + dx, bottom: y + dy };
}

export function labelFits(
  box: ScreenArea,
  area: ScreenArea,
  exclusions: readonly ScreenArea[],
): boolean {
  return (
    box.left >= area.left &&
    box.right <= area.right &&
    box.top >= area.top &&
    box.bottom <= area.bottom &&
    !exclusions.some((other) => overlaps(box, other))
  );
}

/** Whether a screen-space segment touches an exclusion box, including at its ends. */
export function intersectsLabelBox(
  x: number,
  y: number,
  endX: number,
  endY: number,
  { left, top, right, bottom }: ScreenArea,
): boolean {
  const axis = (start: number, end: number, min: number, max: number): [number, number] => {
    const delta = end - start;
    if (!delta) return start >= min && start <= max ? [0, 1] : [1, 0];
    const first = (min - start) / delta;
    const last = (max - start) / delta;
    return [Math.min(first, last), Math.max(first, last)];
  };
  const [enterX, exitX] = axis(x, endX, left, right);
  const [enterY, exitY] = axis(y, endY, top, bottom);
  return Math.max(0, enterX, enterY) <= Math.min(1, exitX, exitY);
}

/**
 * Text centres around the dot, in order of preference: right, left, then the four diagonals, then
 * above and below. The text box never covers its own dot.
 */
export function labelOffsets(
  label: Pick<
    LabelCandidate,
    'width' | 'height' | 'radius' | 'backplate' | 'textClearance' | 'artGap'
  >,
): [number, number][] {
  const { width: w, height: h, radius: r, backplate, textClearance = 0, artGap } = label;
  const side = r + 1 + w / 2;
  const diagonal = r + w / 2 - 4;
  // the text boxes carry about 4 px of halo padding, so the glyphs clear the dot
  const lift = h / 2 + r + (backplate ? 1 : -3);
  const vertical = r + 1 + h / 2;
  const offsets: [number, number][] = [
    [side, 0],
    [-side, 0],
    [diagonal, -lift],
    [diagonal, lift],
    [-diagonal, -lift],
    [-diagonal, lift],
    [0, -vertical],
    [0, vertical],
  ];
  if (artGap) {
    for (const gap of [artGap / 2, artGap]) {
      offsets.push(
        [side + gap, 0],
        [-side - gap, 0],
        [diagonal + gap, -lift],
        [-diagonal - gap, -lift],
        [diagonal + gap, lift],
        [-diagonal - gap, lift],
        [0, -vertical - gap],
        [0, vertical + gap],
        [diagonal, -lift - gap],
        [-diagonal, -lift - gap],
        [diagonal, lift + gap],
        [-diagonal, lift + gap],
      );
    }
  }
  if (textClearance) {
    // A second vertical offset can separate stacked names while keeping them next to their dots.
    return [
      ...offsets,
      ...offsets
        .slice(2)
        .map(([x, y]): [number, number] => [x, y + (Math.sign(y) * textClearance) / 2]),
    ];
  }
  return offsets;
}

/** The padded boxes of a placed label: its text and its dot. */
export function placementBoxes<T extends LabelCandidate>(
  { label, textX, textY }: Placement<T>,
  gap: number,
): [ScreenArea, ScreenArea] {
  return [
    labelBox(textX, textY, label.width, label.height, gap),
    labelBox(label.x, label.y, 2 * label.radius, 2 * label.radius, gap),
  ];
}

// Split the clearance across both labels. Compact overviews also leave room between stacked rows.
function rowBox({ label, textX, textY }: Placement<LabelCandidate>): ScreenArea {
  const clearance = label.textClearance ?? 0;
  return labelBox(
    textX,
    textY,
    label.width + Math.max(label.rowGap ?? 8, clearance),
    label.height + clearance,
    0,
  );
}

/**
 * Places labels in the given priority order (earlier wins) beside their dots. Only the area, the
 * exclusions and earlier labels can drop a label. `cost` (water under the text) and the dots of later
 * labels only choose the side: each label takes the cheapest free position. At most `limit` labels.
 */
export function placeLabels<T extends LabelCandidate>(
  candidates: readonly T[],
  area: ScreenArea,
  gap: number,
  limit: number,
  exclusions: readonly ScreenArea[] = [],
  cost: (text: ScreenArea, label: T) => number = () => 0,
  fallback?: (label: T) => T | undefined,
): Placement<T>[] {
  const occupied: ScreenArea[] = [...exclusions];
  const accepted: Placement<T>[] = [];
  const rows: ScreenArea[] = [];
  const dots = new DotIndex(candidates, gap);
  const choose = (label: T, index: number): Placement<T> | null => {
    let best: Placement<T> | null = null;
    let bestCost = Infinity;
    labelOffsets(label).forEach(([dx, dy], side) => {
      const placement = { label, textX: label.x + dx, textY: label.y + dy };
      const boxes = placementBoxes(placement, gap);
      if (!boxes.every((box) => labelFits(box, area, occupied))) return;
      const sameRow = rowBox(placement);
      if (rows.some((row) => overlaps(row, sameRow))) return;
      const text = labelBox(placement.textX, placement.textY, label.width, label.height, 0);
      const total = SIDE_COST * side + WATER_COST * cost(text, label) + dots.cost(text, index);
      if (total < bestCost) {
        best = placement;
        bestCost = total;
      }
    });
    return best;
  };
  candidates.forEach((label, index) => {
    if (accepted.length >= limit) return;
    let best = choose(label, index);
    if (!best && fallback) {
      const compact = fallback(label);
      if (compact) best = choose(compact, index);
    }
    if (!best) return;
    occupied.push(...placementBoxes(best, gap));
    rows.push(rowBox(best));
    accepted.push(best);
  });
  return accepted;
}

/** Dots of the candidates in 64 px buckets, to price the dots of later labels that a text would cover. */
class DotIndex {
  private static readonly CELL = 64;
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly candidates: readonly LabelCandidate[],
    private readonly gap: number,
  ) {
    candidates.forEach(({ x, y }, index) => {
      const key = `${Math.floor(x / DotIndex.CELL)},${Math.floor(y / DotIndex.CELL)}`;
      const bucket = this.buckets.get(key);
      if (bucket) bucket.push(index);
      else this.buckets.set(key, [index]);
    });
  }

  /** Cost of the later dots whose padded box the padded text box would touch (so they could not be placed). */
  cost(text: ScreenArea, self: number): number {
    const cell = DotIndex.CELL;
    const reach = 2 * this.gap + 4;
    let total = 0;
    const left = Math.floor((text.left - reach) / cell);
    const right = Math.floor((text.right + reach) / cell);
    for (let cx = left; cx <= right; cx++) {
      const top = Math.floor((text.top - reach) / cell);
      const bottom = Math.floor((text.bottom + reach) / cell);
      for (let cy = top; cy <= bottom; cy++) {
        for (const index of this.buckets.get(`${cx},${cy}`) ?? []) {
          const other = this.candidates[index];
          const pad = 2 * this.gap + other.radius;
          if (
            index > self &&
            other.x > text.left - pad &&
            other.x < text.right + pad &&
            other.y > text.top - pad &&
            other.y < text.bottom + pad
          )
            total += dotWeight(other, index - self);
        }
      }
    }
    return total;
  }
}

/** Tile lookup in EPSG:3035 world coordinates, used by the placement cost. */
export type WaterTest = (x: number, y: number) => boolean;

export function waterShare(
  text: ScreenArea,
  toWorld: (x: number, y: number) => [number, number],
  isWater: WaterTest,
): number {
  let hits = 0;
  const columns = 4;
  const rows = 2;
  for (let i = 0; i < columns; i++) {
    for (let j = 0; j < rows; j++) {
      const x = text.left + ((text.right - text.left) * (i + 0.5)) / columns;
      const y = text.top + ((text.bottom - text.top) * (j + 0.5)) / rows;
      if (isWater(...toWorld(x, y))) hits++;
    }
  }
  return hits / (columns * rows);
}
