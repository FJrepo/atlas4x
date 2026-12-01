import { Container, type Geometry, Mesh, Texture } from 'pixi.js';

/** Clips a group of stroked overlays to the triangles in the tile fill mesh. */
export class TileLineClip extends Container {
  private stencil?: Mesh<Geometry>;

  constructor() {
    super({ eventMode: 'none', visible: false });
  }

  setCoverage(geometry?: Geometry): void {
    this.mask = null;
    this.stencil?.destroy();
    this.stencil = undefined;
    if (geometry) {
      // Borrow the resident tile buffers. Draw the mask in the same coordinate space as the lines.
      this.stencil = this.addChild(
        new Mesh({ geometry, texture: Texture.WHITE, eventMode: 'none' }),
      );
      this.mask = this.stencil;
    }
  }

  override destroy(): void {
    this.setCoverage();
    super.destroy({ children: true });
  }
}
