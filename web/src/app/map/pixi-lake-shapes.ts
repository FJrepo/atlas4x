import { Container, FillGradient, Graphics, Text } from 'pixi.js';
import { WIDTH, type Point } from '../core/grid/grid';
import { lakeContains, type LakePolygon, type LakeShape } from '../core/release/lake-shapes';
import { LIGHT_THEME, type MapTheme } from './map-theme';
import { labelFits, type ScreenArea } from './place-labels';
import { waterSpans } from './lake-water';
import { mapPoint } from './camera-transform';

const DETAIL_ZOOM = 45;
const LABEL_MIN_PX = 16;
interface IndexedPolygon {
  name: string;
  polygon: LakePolygon;
  bounds: ScreenArea;
}

function indexPolygon(name: string, polygon: LakePolygon): IndexedPolygon {
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  for (const [x, y] of polygon[0]) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return { name, polygon, bounds: { left, right, top, bottom } };
}

export class PixiLakeShapes {
  readonly graphics = new Graphics({ eventMode: 'none' });
  readonly labels = new Container({ eventMode: 'none' });
  private lakes: readonly LakeShape[] = [];
  private polygons: readonly IndexedPolygon[] = [];
  private theme = LIGHT_THEME;
  private detailed = false;
  private dirty = false;
  private terrain = false;
  private gradient?: FillGradient;
  private anchors = new Map<string, Point[]>();
  private texts = new Map<string, Text>();

  setLakes(lakes: readonly LakeShape[]): void {
    this.lakes = lakes.slice().sort((a, b) => b.areaKm2 - a.areaKm2);
    this.polygons = this.lakes.flatMap(({ name, detail }) =>
      detail.map((polygon) => indexPolygon(name, polygon)),
    );
    this.clearLabels();
    this.dirty = true;
  }

  setTheme(theme: MapTheme): void {
    if (theme === this.theme) return;
    this.theme = theme;
    this.clearLabels();
    this.dirty = true;
  }

  prepareFrame(zoom: number): void {
    const detailed = zoom >= DETAIL_ZOOM;
    if (!this.dirty && detailed === this.detailed) return;
    this.detailed = detailed;
    this.dirty = false;
    this.draw();
  }

  lakeAt(x: number, y: number): string | undefined {
    return this.polygons.find(
      ({ polygon, bounds: b }) =>
        x >= b.left && x <= b.right && y >= b.top && y <= b.bottom && lakeContains([x, y], polygon),
    )?.name;
  }

  setTerrain(terrain: boolean): void {
    if (terrain === this.terrain) return;
    this.terrain = terrain;
    this.dirty = true;
  }

  releaseGradient(): void {
    this.gradient?.destroy();
    this.gradient = undefined;
  }

  private draw(): void {
    this.graphics.clear();
    this.releaseGradient();
    this.anchors.clear();
    if (!this.lakes.length) return;
    const night = this.theme.id === 'dark';
    const deep = night ? '#294e68' : '#306881';
    const shallow = night ? '#518795' : '#66a3a5';
    const mid = this.terrain ? this.theme.lakeFill : this.theme.lakeMuted;
    this.gradient = new FillGradient({
      start: { x: 0, y: 0 },
      end: { x: 0.3, y: 1 },
      colorStops: [
        { offset: 0, color: this.terrain ? shallow : mid },
        { offset: 0.55, color: mid },
        { offset: 1, color: this.terrain ? deep : mid },
      ],
      textureSize: 32,
    });
    const ring = (points: readonly Point[]) =>
      points.slice(0, -1).flatMap(([x, y]) => mapPoint(x, y));
    for (const lake of this.lakes) {
      const alternatives: { point: Point; width: number }[] = [];
      const polygons = this.detailed ? lake.detail : lake.overview;
      for (const polygon of polygons) {
        const [shell, ...holes] = polygon;
        this.graphics.poly(ring(shell)).fill(this.gradient);
        for (const hole of holes) this.graphics.poly(ring(hole));
        if (holes.length) this.graphics.cut();
        for (const edge of polygon) this.graphics.poly(ring(edge));
        this.graphics.stroke({
          color: night ? '#a6cecc' : '#c3dfc8',
          alpha: this.terrain ? 0.62 : 0.26,
          width: this.detailed ? 0.032 : 0.052,
          join: 'round',
        });
        const { top, bottom } = indexPolygon(lake.name, polygon).bounds;
        const step = Math.min(1100, (bottom - top) / 7);
        for (let row = 0, y = top + step / 2; y < bottom; row++, y += step) {
          for (const [west, east] of waterSpans(polygon, y)) {
            alternatives.push({ point: [(west + east) / 2, y], width: east - west });
            if (!this.detailed || !this.terrain) continue;
            const spacing = 1750;
            let column = Math.ceil(west / spacing);
            for (; column * spacing < east; column++) {
              const jitter = Math.sin(row * 71.3 + column * 43.1);
              const wx = column * spacing + jitter * 580;
              const length = 260 + 85 * jitter;
              if (wx - length < west + 60 || wx + length > east - 60) continue;
              const [mx, my] = mapPoint(wx, y);
              const dx = length / WIDTH;
              this.graphics
                .moveTo(mx - dx, my)
                .quadraticCurveTo(mx - dx * 0.4, my + 0.012, mx, my + 0.003)
                .quadraticCurveTo(mx + dx * 0.55, my - 0.006, mx + dx, my);
            }
          }
        }
        if (this.detailed && this.terrain)
          this.graphics.stroke({
            color: night ? '#d5e8e4' : '#e0f1df',
            alpha: night ? 0.29 : 0.25,
            width: 0.008,
            cap: 'round',
          });
      }
      // Prefer a broad stretch of open water. Precise label points can sit on a thin bay.
      alternatives.sort((a, b) => b.width - a.width);
      const anchors = alternatives.slice(0, 64).map(({ point }) => point);
      if (polygons.some((polygon) => lakeContains(lake.label, polygon))) anchors.push(lake.label);
      this.anchors.set(lake.name, anchors);
    }
  }

  private clearLabels(): void {
    for (const label of this.labels.removeChildren()) label.destroy();
    this.texts.clear();
  }

  placeLabels(
    x: number,
    y: number,
    zoom: number,
    area: ScreenArea,
    exclusions: readonly ScreenArea[],
  ): void {
    for (const text of this.texts.values()) text.visible = false;
    const used = [...exclusions];
    for (const lake of this.lakes) {
      if ((Math.sqrt(lake.areaKm2) * zoom * 1000) / WIDTH < LABEL_MIN_PX) break;
      const anchors = this.anchors.get(lake.name) ?? [];
      const onScreen = anchors
        .map((point) => {
          const [u, v] = mapPoint(...point);
          return [x + u * zoom, y + v * zoom];
        })
        .filter(
          ([tx, ty]) => tx >= area.left && tx <= area.right && ty >= area.top && ty <= area.bottom,
        );
      if (!onScreen.length) continue;
      let text = this.texts.get(lake.name);
      if (!text) {
        text = new Text({
          text: lake.name,
          anchor: 0.5,
          eventMode: 'none',
          style: {
            fontFamily: 'system-ui, sans-serif',
            fontSize: 13,
            fontStyle: 'italic',
            fontWeight: '600',
            fill: this.theme.lakeInk,
            stroke: { color: this.theme.labelHalo, width: 2.5, join: 'round' },
          },
        });
        text.visible = false;
        this.texts.set(lake.name, text);
        this.labels.addChild(text);
      }
      const width = text.width / 2 + 3;
      const height = text.height / 2 + 3;
      for (const [tx, ty] of onScreen) {
        const box = { left: tx - width, right: tx + width, top: ty - height, bottom: ty + height };
        if (!labelFits(box, area, used)) continue;
        text.visible = true;
        text.position.set(tx, ty);
        used.push(box);
        break;
      }
    }
  }
}
