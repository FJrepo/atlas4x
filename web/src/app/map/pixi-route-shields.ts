import { CanvasSource, Container, Sprite, Texture } from 'pixi.js';
import type { ThemeId } from './map-theme';
import { placeRouteShields, ROUTE_SHIELD_HEIGHT, routeShieldWidth } from './route-shield-layout';

export class PixiRouteShields extends Container<Sprite> {
  private textures = new Map<string, Texture>();
  private theme?: ThemeId;
  private resolution = 0;
  drawn: ReturnType<typeof placeRouteShields> = [];

  constructor() {
    super({ eventMode: 'none' });
    this.visible = false;
  }

  update(drawn: ReturnType<typeof placeRouteShields>, theme: ThemeId, resolution: number): void {
    if (theme !== this.theme || resolution !== this.resolution) {
      this.clearTextures();
      this.theme = theme;
      this.resolution = resolution;
    }
    this.drawn = drawn;
    this.visible = drawn.length > 0;
    for (const [i, { route, x, y }] of drawn.entries()) {
      const sprite = this.children[i] ?? this.addChild(new Sprite({ anchor: 0.5 }));
      sprite.texture = this.texture(route);
      sprite.position.set(x, y);
      sprite.visible = true;
    }
    for (let i = drawn.length; i < this.children.length; i++) this.children[i].visible = false;
  }

  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    this.drawn = [];
  }

  get texturePixels(): number {
    let bytes = 0;
    for (const { source } of this.textures.values())
      bytes += source.pixelWidth * source.pixelHeight * 4;
    return bytes;
  }

  private texture(route: string): Texture {
    const cached = this.textures.get(route);
    if (cached) return cached;
    const w = routeShieldWidth(route);
    const h = ROUTE_SHIELD_HEIGHT;
    const source = new CanvasSource({
      resource: document.createElement('canvas'),
      width: w,
      height: h,
      resolution: this.resolution,
    });
    const g = source.context2D;
    g.scale(this.resolution, this.resolution);
    const light = this.theme === 'light';
    g.fillStyle = light ? '#fff1d3' : '#39271f';
    g.strokeStyle = light ? '#63391f' : '#e2aa68';
    g.lineWidth = light ? 1.8 : 1.2;
    g.beginPath();
    g.moveTo(5, 1);
    g.lineTo(w - 5, 1);
    g.lineTo(w - 1, h / 2);
    g.lineTo(w - 5, h - 1);
    g.lineTo(5, h - 1);
    g.lineTo(1, h / 2);
    g.closePath();
    g.fill();
    g.stroke();
    g.font = '700 10px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = light ? '#582d18' : '#ffe4b7';
    g.fillText(route, w / 2, h / 2);
    const texture = new Texture({ source });
    this.textures.set(route, texture);
    return texture;
  }

  private clearTextures(): void {
    for (const texture of this.textures.values()) texture.destroy(true);
    this.textures.clear();
  }

  override destroy(): void {
    this.clearTextures();
    super.destroy({ children: true });
  }
}
