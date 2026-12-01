import { BufferImageSource, Container, type Geometry, Mesh, Texture } from 'pixi.js';
import { center, DIRECTIONS, neighbour, tileKey, vertices } from '../core/grid/grid';
import type { TileIndex } from '../core/release/release';
import { indexedGeometry } from './indexed-geometry';
import { rgb } from './palette';
import { mapPoint } from './camera-transform';

/** State colours, in the order of the states' IDs (Java String order). Bright enough for both themes. */
export const STATE_COLORS = [
  '#e8517f',
  '#f2a93b',
  '#38b6e0',
  '#a07cf0',
  '#ff7a59',
  '#4fd18b',
  '#f4d03f',
  '#5b8ff9',
  '#ff8fd8',
  '#7fd6c2',
  '#c9a0ff',
  '#ffd58a',
] as const;

export interface StateEdge {
  tile: number;
  /** Index into DIRECTIONS. */
  direction: number;
  /** Colour index of the tile's state. */
  state: number;
}

/**
 * Hex edges where a tile's state differs from its neighbour's (or the neighbour has no state or is
 * not in the release). Each such edge appears once per side, so both states draw their own band.
 */
export function stateEdges(
  tiles: Pick<TileIndex, 'q' | 'r' | 'byKey'>,
  states: readonly (string | null)[],
): { edges: StateEdge[]; states: string[] } {
  const ids = [...new Set(states.filter((id): id is string => id !== null))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const color = new Map(ids.map((id, index) => [id, index]));
  const edges: StateEdge[] = [];
  states.forEach((state, tile) => {
    if (state === null) return;
    DIRECTIONS.forEach((direction, index) => {
      const next = neighbour(tiles.q[tile], tiles.r[tile], direction);
      const other = tiles.byKey.get(tileKey(next.q, next.r));
      if (other !== undefined && states[other] === state) return;
      edges.push({ tile, direction: index, state: color.get(state)! });
    });
  });
  return { edges, states: ids };
}

/** Band width in map units (hex widths) for a zoom in CSS px per hex. */
export function bandWidth(zoom: number): number {
  // A shared state boundary consists of two bands, one on each side.
  const pixels = Math.min(1.75, Math.max(1, zoom * 0.035));
  return pixels / Math.max(zoom, 1e-6);
}

/** Coloured bands along the inside of state edges, from a small palette texture. */
export class StateBorders extends Container<Mesh<Geometry>> {
  private mesh?: Mesh<Geometry>;
  private texture?: Texture;
  private edges: StateEdge[] = [];
  private q: Int32Array<ArrayBufferLike> = new Int32Array(0);
  private r: Int32Array<ArrayBufferLike> = new Int32Array(0);
  private bandWidth = 0;
  stateIds: string[] = [];

  constructor() {
    super({ eventMode: 'none', visible: false });
  }

  setStates(tiles: TileIndex, states: readonly (string | null)[]): void {
    this.clear();
    const { edges, states: ids } = stateEdges(tiles, states);
    this.edges = edges;
    this.stateIds = ids;
    this.q = tiles.q;
    this.r = tiles.r;
    this.bandWidth = 0;
  }

  get stateColors(): string[] {
    return this.stateIds.map((_, index) => STATE_COLORS[index % STATE_COLORS.length]);
  }

  /** Rebuilds the bands when the on-screen width would change noticeably. */
  update(zoom: number): void {
    if (!this.visible || !this.edges.length) return;
    const width = bandWidth(zoom);
    if (this.mesh && this.bandWidth >= width * 0.88 && this.bandWidth * zoom <= 1.75) return;
    // Leave room for small zoom increases before rebuilding the bands.
    const drawnWidth = bandWidth(zoom * 1.08);
    this.bandWidth = drawnWidth;
    const positions = new Float32Array(this.edges.length * 8);
    const uvs = new Float32Array(this.edges.length * 8);
    const indices = new Uint32Array(this.edges.length * 6);
    const palette = STATE_COLORS.length;
    this.edges.forEach(({ tile, direction, state }, index) => {
      const corners = vertices(this.q[tile], this.r[tile]).map(([x, y]) => mapPoint(x, y));
      const [cx, cy] = mapPoint(...center(this.q[tile], this.r[tile]));
      const vertex = (1 - direction + 6) % 6;
      const a = corners[vertex];
      const b = corners[(vertex + 1) % 6];
      // The apothem is 0.5 hex widths, so moving 2w of the way to the centre insets the edge by w.
      const t = 2 * drawnWidth;
      positions.set(
        [
          a[0],
          a[1],
          b[0],
          b[1],
          b[0] + (cx - b[0]) * t,
          b[1] + (cy - b[1]) * t,
          a[0] + (cx - a[0]) * t,
          a[1] + (cy - a[1]) * t,
        ],
        index * 8,
      );
      const u = ((state % palette) + 0.5) / palette;
      uvs.set([u, 0.5, u, 0.5, u, 0.5, u, 0.5], index * 8);
      const base = index * 4;
      indices.set([base, base + 1, base + 2, base, base + 2, base + 3], index * 6);
    });
    if (this.mesh) {
      const geometry = this.mesh.geometry;
      geometry.getBuffer('aPosition').data = positions;
      return;
    }
    this.texture ??= paletteTexture();
    this.mesh = new Mesh({
      geometry: indexedGeometry(positions, indices, uvs),
      texture: this.texture,
      eventMode: 'none',
    });
    this.addChild(this.mesh);
  }

  setVisible(visible: boolean, zoom: number): void {
    this.visible = visible && this.edges.length > 0;
    this.update(zoom);
  }

  get bufferList(): Geometry[] {
    return this.mesh ? [this.mesh.geometry] : [];
  }

  private clear(): void {
    if (this.mesh) {
      const geometry = this.mesh.geometry;
      this.mesh.destroy();
      geometry.destroy(true);
    }
    this.mesh = undefined;
  }

  override destroy(): void {
    this.clear();
    this.texture?.destroy(true);
    super.destroy();
  }
}

function paletteTexture(): Texture {
  const pixels = new Uint8Array(STATE_COLORS.length * 4);
  STATE_COLORS.forEach((color, index) => pixels.set([...rgb(color), 255], index * 4));
  return new Texture({
    source: new BufferImageSource({
      resource: pixels,
      width: STATE_COLORS.length,
      height: 1,
      scaleMode: 'nearest',
    }),
  });
}
