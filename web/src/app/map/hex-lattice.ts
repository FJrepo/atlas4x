import { Container, Sprite, Texture } from 'pixi.js';
import type { TileIndex } from '../core/release/release';
import { LineCoverage } from './line-clip';
import { LIGHT_THEME } from './map-theme';
import { hexColor, rgb } from './palette';
import type { ScreenArea } from './place-labels';

export function opaqueInterior(
  { q, r }: Pick<TileIndex, 'q' | 'r'>,
  bounds: ScreenArea,
): ScreenArea | undefined {
  // Leave room for the tips and staggering of the perimeter hexes. A sparse release
  // or an interior hole may prevent this optimization, so verify the whole rectangle.
  const area = {
    left: bounds.left + 1,
    top: bounds.top + 1,
    right: bounds.right - 1,
    bottom: bounds.bottom - 1,
  };
  if (area.left >= area.right || area.top >= area.bottom) return undefined;
  return new LineCoverage(q, r).classify(area) === 'inside' ? area : undefined;
}

/** Opaque backdrop outside the covered rectangle, including holes in sparse releases. */
export class HexLattice extends Container<Sprite> {
  private covered?: ScreenArea;
  private view?: { width: number; height: number; x: number; y: number; zoom: number };

  constructor() {
    super({ eventMode: 'none' });
    for (let i = 0; i < 4; i++)
      this.addChild(new Sprite({ texture: Texture.WHITE, eventMode: 'none', blendMode: 'none' }));
  }

  setPalette(outside: string, theme = LIGHT_THEME): string {
    const fill = theme.lattice(outside);
    const background = rgb(theme.background);
    const [r, g, b] = fill.map((v, i) => Math.round(v * 0.82 + background[i] * 0.18));
    this.tint = hexColor(r, g, b);
    return theme.latticeSeam(fill);
  }

  setCoveredArea(area?: ScreenArea): void {
    this.covered = area;
    this.view = undefined;
  }

  cover(width: number, height: number, x: number, y: number, zoom: number): void {
    const previous = this.view;
    if (
      previous &&
      previous.width === width &&
      previous.height === height &&
      previous.x === x &&
      previous.y === y &&
      previous.zoom === zoom
    )
      return;
    this.view = { width, height, x, y, zoom };

    const patch = (index: number, left: number, top: number, right: number, bottom: number) => {
      const tile = this.children[index];
      tile.visible = right > left && bottom > top;
      if (!tile.visible) return;
      tile.position.set(left, top);
      tile.width = right - left;
      tile.height = bottom - top;
    };
    const area = this.covered;
    // Leave a pixel of overlap at the canvas border and round the cutout inward.
    const left = area ? Math.max(1, Math.ceil(area.left * zoom + x)) : 0;
    const right = area ? Math.min(width - 1, Math.floor(area.right * zoom + x)) : 0;
    const top = area ? Math.max(1, Math.ceil(area.top * zoom + y)) : 0;
    const bottom = area ? Math.min(height - 1, Math.floor(area.bottom * zoom + y)) : 0;
    if (left >= right || top >= bottom) {
      patch(0, 0, 0, width, height);
      for (let i = 1; i < this.children.length; i++) this.children[i].visible = false;
      return;
    }
    patch(0, 0, 0, width, top);
    patch(1, 0, bottom, width, height);
    patch(2, 0, top, left, bottom);
    patch(3, right, top, width, bottom);
  }
}
