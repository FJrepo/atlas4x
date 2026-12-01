import { Buffer, BufferUsage, CanvasSource, Container, Geometry, Mesh, Texture } from 'pixi.js';
import { center } from '../core/grid/grid';
import type { MetricValue } from '../core/release/release';
import { drawYieldIcon } from '../yields/yield-icons';
import { YIELDS, type YieldName } from '../yields/yields';
import type { ScreenArea } from './place-labels';
import { mapPoint } from './camera-transform';
import {
  BADGE_MIN_HEX_PX,
  BoxIndex,
  PIP_MIN_HEX_PX,
  badgeSize,
  clusterLayouts,
  pipAlpha,
  pipSize,
  placeCluster,
  type ClusterLayout,
} from './yield-pip-layout';

/** What the pip layer shows: one yield's pips, or per-yield badges with counts for the total view. */
export type YieldPipMode =
  | { kind: 'single'; name: YieldName; values: readonly MetricValue[] }
  | { kind: 'total'; columns: readonly { name: YieldName; values: readonly MetricValue[] }[] };

// Atlas: one row per yield; column 0 is the plain token, columns 1–5 the token with a count badge.
const CELL = 64;
const PAD = 2;
const COLUMNS = 6;
const ATLAS_WIDTH = COLUMNS * (CELL + 2 * PAD);
const ATLAS_HEIGHT = YIELDS.length * (CELL + 2 * PAD);
/** Numbers per quad record: x, y, atlas row, atlas column, size. */
const QUAD = 5;
/** Badge cells draw the token smaller so the count badge fits inside the cell. */
const BADGE_TOKEN = 0.8;

function cellOrigin(yieldIndex: number, column: number): [number, number] {
  return [column * (CELL + 2 * PAD) + PAD, yieldIndex * (CELL + 2 * PAD) + PAD];
}

function drawAtlas(context: CanvasRenderingContext2D): void {
  context.clearRect(0, 0, ATLAS_WIDTH, ATLAS_HEIGHT);
  YIELDS.forEach((name, row) => {
    const [x, y] = cellOrigin(row, 0);
    drawYieldIcon(context, name, x + CELL / 2, y + CELL / 2, CELL - 4);
    for (let count = 1; count <= 5; count++) {
      const [left, top] = cellOrigin(row, count);
      const token = CELL * BADGE_TOKEN;
      drawYieldIcon(context, name, left + token / 2 + 1, top + token / 2 + 1, token - 2);
      const radius = CELL * 0.21;
      const bx = left + CELL - radius - 1;
      const by = top + CELL - radius - 1;
      context.beginPath();
      context.arc(bx, by, radius, 0, Math.PI * 2);
      context.fillStyle = '#16202e';
      context.fill();
      context.lineWidth = 2.5;
      context.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      context.stroke();
      context.fillStyle = '#ffffff';
      context.font = `700 ${Math.round(radius * 1.45)}px system-ui, sans-serif`;
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(String(count), bx, by + radius * 0.06);
    }
  });
}

/**
 * Yield pips in screen space above the tile fills and below landmarks and labels. The quads are
 * rebuilt when labels are placed (zoom, layout, end of a pan), skipping hexes whose middle and both
 * halves are covered by a label, banner, landmark or park name; during a pan the layer just shifts.
 * Only full-coverage tiles get pips; neighbours keep their fill.
 */
export class PixiYieldPips extends Container {
  private texture?: Texture;
  private mesh?: Mesh<Geometry>;
  private mode: YieldPipMode | null = null;
  private q: Int32Array = new Int32Array(0);
  private r: Int32Array = new Int32Array(0);
  private fog: readonly boolean[] = [];
  private centres = new Float32Array(0);
  private placedX = 0;
  private placedY = 0;
  private positions = new Float32Array(0);
  private uvs = new Float32Array(0);
  private indices = new Uint32Array(0);
  /** Hexes and tokens drawn after the last placement (tests and the benchmark hook). */
  shownTiles = 0;
  shownTokens = 0;
  /** Village names the pips covered at the last placement. */
  displacedLabels = 0;

  constructor() {
    super({ eventMode: 'none', visible: false });
  }

  setTiles(q: Int32Array, r: Int32Array, fog: readonly boolean[]): void {
    this.q = q;
    this.r = r;
    this.fog = fog;
    this.centres = new Float32Array(q.length * 2);
    for (let tile = 0; tile < q.length; tile++) {
      const [x, y] = mapPoint(...center(q[tile], r[tile]));
      this.centres[tile * 2] = x;
      this.centres[tile * 2 + 1] = y;
    }
  }

  setMode(mode: YieldPipMode | null): void {
    this.mode = mode;
    if (!mode) this.clear();
  }

  get active(): boolean {
    return this.mode !== null;
  }

  /** Texture and quad buffer bytes for the benchmark counters. */
  get texturePixels(): number {
    return this.texture ? ATLAS_WIDTH * ATLAS_HEIGHT * 4 : 0;
  }

  /** Typed arrays owned by the layer (tile centres and the current quads). */
  get arrays(): ArrayBufferLike[] {
    return [this.centres.buffer, this.positions.buffer, this.uvs.buffer, this.indices.buffer];
  }

  /**
   * Rebuilds the quads for the view and returns the minor labels the pips displaced. `area` bounds the
   * hexes considered (the visible workspace plus a margin, so a short pan shows pips before the next
   * placement). `fixed` boxes (towns, banners, dots, landmarks, park names) are always kept clear. A
   * hex looks for a spot clear of the `minor` village names too. In the total view only, when there is
   * none, its badges may cover a village name (text and dot), which then gives way as it does for
   * landmarks. A single yield's row of pips falls back to one token with the count, and the hex
   * shows no pips only when that does not fit either (its fill still shows the value).
   */
  place(
    offsetX: number,
    offsetY: number,
    zoom: number,
    area: ScreenArea,
    fixed: readonly ScreenArea[],
    minor: readonly { id: string; boxes: readonly ScreenArea[] }[] = [],
  ): string[] {
    this.placedX = offsetX;
    this.placedY = offsetY;
    this.position.set(0, 0);
    const mode = this.mode;
    const minimum = mode?.kind === 'total' ? BADGE_MIN_HEX_PX : PIP_MIN_HEX_PX;
    if (!mode || zoom < minimum) {
      this.clear();
      return [];
    }
    this.texture ??= this.atlas();
    const size = mode.kind === 'total' ? badgeSize(zoom) : pipSize(zoom);
    const quads: number[] = [];
    let tiles = 0;
    const margin = zoom;
    const hard = new BoxIndex(fixed);
    const soft = new BoxIndex(
      minor.flatMap(({ id, boxes }) => boxes.map((box) => ({ ...box, id }))),
    );
    const displaced = new Set<string>();
    const taken = (box: ScreenArea) =>
      hard.hits(box) || soft.overlapping(box).some(({ id }) => !displaced.has(id));
    const layouts = new Map<string, ClusterLayout[]>();
    const layoutsFor = (count: number, tokenSize: number) => {
      const key = `${count}@${tokenSize}`;
      let found = layouts.get(key);
      if (!found) layouts.set(key, (found = clusterLayouts(count, tokenSize, zoom)));
      return found;
    };
    const emit = (
      x: number,
      y: number,
      cells: [number, number][],
      offsets: [number, number][],
      tokenSize: number,
    ) => {
      tiles++;
      cells.forEach(([row, column], index) => {
        quads.push(
          Math.round(x + offsets[index][0]),
          Math.round(y + offsets[index][1]),
          row,
          column,
          tokenSize,
        );
      });
    };
    const badge = badgeSize(zoom);
    for (let tile = 0; tile < this.q.length; tile++) {
      if (this.fog[tile]) continue;
      const x = this.centres[tile * 2] * zoom + offsetX;
      const y = this.centres[tile * 2 + 1] * zoom + offsetY;
      if (
        x < area.left - margin ||
        x > area.right + margin ||
        y < area.top - margin ||
        y > area.bottom + margin
      ) {
        continue;
      }
      const cells = this.cells(mode, tile);
      if (!cells.length) continue;
      const placed = placeCluster(x, y, layoutsFor(cells.length, size), area, taken);
      if (placed) {
        emit(x, y, cells, placed.layout.offsets, size);
        continue;
      }
      if (mode.kind === 'single') {
        // No room for a row of pips: one token with the count, as in the total view.
        if (cells.length === 1) continue;
        const compact: [number, number][] = [[cells[0][0], cells.length]];
        const single = placeCluster(x, y, layoutsFor(1, badge), area, taken);
        if (single) emit(x, y, compact, single.layout.offsets, badge);
        continue;
      }
      const covering = placeCluster(x, y, layoutsFor(cells.length, size), area, (box) =>
        hard.hits(box),
      );
      if (!covering) continue;
      for (const row of covering.rows)
        for (const { id } of soft.overlapping(row)) displaced.add(id);
      emit(x, y, cells, covering.layout.offsets, size);
    }
    this.build(quads);
    this.shownTiles = tiles;
    this.shownTokens = quads.length / QUAD;
    this.alpha = mode.kind === 'total' ? 1 : pipAlpha(zoom);
    this.visible = this.shownTokens > 0;
    this.displacedLabels = displaced.size;
    return [...displaced];
  }

  /** Shifts the placed pips with a pan. */
  draw(offsetX: number, offsetY: number): void {
    this.position.set(offsetX - this.placedX, offsetY - this.placedY);
  }

  /** Atlas cells (row = yield, column = 0 plain or the count) of a tile, in yield order. */
  private cells(mode: YieldPipMode, tile: number): [number, number][] {
    if (mode.kind === 'single') {
      const value = mode.values[tile];
      const pips = typeof value === 'number' ? Math.max(0, Math.min(5, Math.round(value))) : 0;
      const row = YIELDS.indexOf(mode.name);
      return Array.from({ length: pips }, () => [row, 0] as [number, number]);
    }
    const cells: [number, number][] = [];
    for (const { name, values } of mode.columns) {
      const value = values[tile];
      if (typeof value === 'number' && value >= 1)
        cells.push([YIELDS.indexOf(name), Math.min(5, Math.round(value))]);
    }
    return cells;
  }

  /** Quads as (x, y, atlas row, atlas column, size) records. */
  private build(quads: readonly number[]): void {
    const count = quads.length / QUAD;
    if (!count) {
      this.clear();
      return;
    }
    const positions = new Float32Array(count * 8);
    const uvs = new Float32Array(count * 8);
    const indices = new Uint32Array(count * 6);
    for (let quad = 0; quad < count; quad++) {
      const x = quads[quad * QUAD];
      const y = quads[quad * QUAD + 1];
      const [left, top] = cellOrigin(quads[quad * QUAD + 2], quads[quad * QUAD + 3]);
      const half = quads[quad * QUAD + 4] / 2;
      const u0 = left / ATLAS_WIDTH;
      const v0 = top / ATLAS_HEIGHT;
      const u1 = (left + CELL) / ATLAS_WIDTH;
      const v1 = (top + CELL) / ATLAS_HEIGHT;
      positions.set(
        [x - half, y - half, x + half, y - half, x + half, y + half, x - half, y + half],
        quad * 8,
      );
      uvs.set([u0, v0, u1, v0, u1, v1, u0, v1], quad * 8);
      const base = quad * 4;
      indices.set([base, base + 1, base + 2, base, base + 2, base + 3], quad * 6);
    }
    this.positions = positions;
    this.uvs = uvs;
    this.indices = indices;
    if (!this.mesh) {
      const attribute = (data: Float32Array) => ({
        buffer: new Buffer({ data, usage: BufferUsage.VERTEX | BufferUsage.COPY_DST }),
        format: 'float32x2' as const,
        stride: 8,
      });
      const geometry = new Geometry({
        topology: 'triangle-list',
        attributes: { aPosition: attribute(positions), aUV: attribute(uvs) },
        indexBuffer: new Buffer({ data: indices, usage: BufferUsage.INDEX | BufferUsage.COPY_DST }),
      });
      this.mesh = new Mesh({ geometry, texture: this.texture!, eventMode: 'none' });
      this.addChild(this.mesh);
    } else {
      const geometry = this.mesh.geometry;
      geometry.getBuffer('aPosition').data = positions;
      geometry.getBuffer('aUV').data = uvs;
      geometry.getIndex().data = indices;
    }
    this.mesh.visible = true;
  }

  private clear(): void {
    this.visible = false;
    this.shownTiles = 0;
    this.shownTokens = 0;
    this.displacedLabels = 0;
    if (this.mesh) this.mesh.visible = false;
  }

  private atlas(): Texture {
    const canvas = document.createElement('canvas');
    const source = new CanvasSource({
      resource: canvas,
      width: ATLAS_WIDTH,
      height: ATLAS_HEIGHT,
      resolution: 1,
      autoGenerateMipmaps: true,
      scaleMode: 'linear',
    });
    drawAtlas(source.context2D);
    source.update();
    return new Texture({ source });
  }

  override destroy(): void {
    const geometry = this.mesh?.geometry;
    super.destroy({ children: true });
    geometry?.destroy(true);
    this.texture?.destroy(true);
    this.texture = undefined;
  }
}
