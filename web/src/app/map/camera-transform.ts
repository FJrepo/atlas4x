import type { FrameViewport } from './frame-viewport';
import type { Viewport } from 'pixi-viewport';
import { RADIUS, WIDTH, type Bbox, type Point } from '../core/grid/grid';
import { CameraBounds } from './camera-bounds';
import type { MapCamera, MapView } from './map-renderer';
import { mapFit, revealOffset, type LandmarkClearance } from './map-fit';
import type { ScreenArea } from './place-labels';

const MIN_WONDER_ZOOM = 64;

export const mapPoint = (x: number, y: number): Point => [x / WIDTH, -y / WIDTH];

export function mapBounds([minX, minY, maxX, maxY]: Bbox): ScreenArea {
  const [left, top] = mapPoint(minX, maxY);
  const [right, bottom] = mapPoint(maxX, minY);
  return { left, top, right, bottom };
}

export class CameraTransform implements MapCamera {
  private bounds?: ScreenArea;
  private tileBounds?: ScreenArea;
  private releaseBounds?: ScreenArea;
  private readonly panBounds: CameraBounds;
  private area: ScreenArea;
  private fitArea: ScreenArea;
  private overlays: readonly ScreenArea[] = [];
  private fitHexes: readonly Point[] = [];
  private viewRevision = 0;
  fitZoom = 1;

  constructor(private viewport: Viewport | FrameViewport) {
    this.area = { left: 0, top: 0, right: viewport.screenWidth, bottom: viewport.screenHeight };
    this.fitArea = this.area;
    this.panBounds = new CameraBounds(viewport);
  }

  attach(viewport: Viewport): CameraBounds {
    viewport.position.copyFrom(this.viewport.position);
    viewport.scale.copyFrom(this.viewport.scale);
    this.viewport = viewport;
    viewport.on('moved', ({ type }) => {
      if (type === 'drag') this.interruptRefit();
    });
    viewport.on('zoomed', ({ type }) => {
      if (type === 'wheel' || type === 'pinch') this.interruptRefit();
    });
    this.configureZoom();
    this.panBounds.attach(viewport);
    this.setPanInertia(this.inertiaEnabled);
    return this.panBounds;
  }

  private inertiaEnabled = true;
  private get inertia() {
    return 'plugins' in this.viewport ? this.viewport.plugins.get('decelerate') : undefined;
  }

  get visibleArea(): ScreenArea {
    return this.area;
  }

  get userViewRevision(): number {
    return this.viewRevision;
  }

  get isRefitting(): boolean {
    return this.panBounds.fitTarget !== undefined;
  }

  canRefit(revision: number): boolean {
    return (
      revision === this.viewRevision &&
      ('input' in this.viewport ? !this.viewport.input.count() : !this.viewport.hasPendingInput)
    );
  }

  interruptRefit(): void {
    this.viewRevision++;
    this.panBounds.stopTransition();
  }

  private get isFitted(): boolean {
    if (!this.bounds) return false;
    const { left, top, right, bottom } = this.fitArea;
    const { fitZoom: zoom } = this;
    const [centreX, centreY] = this.boundsCentre();
    const projected = this.viewport.toScreen(centreX, centreY);
    // Allow a 2% zoom difference and half a hex of drift, including rounded deep links.
    return (
      Math.abs(this.viewport.scale.x - zoom) <= zoom * 0.02 &&
      Math.abs(projected.x - (left + right) / 2) <= zoom / 2 &&
      Math.abs(projected.y - (top + bottom) / 2) <= zoom / 2
    );
  }

  setVisibleArea(
    area: ScreenArea,
    overlays: readonly ScreenArea[],
    refit: boolean | 'animate',
  ): void {
    const transitioning = !!this.panBounds.fitTarget;
    const wasFitted = transitioning || this.isFitted;
    const zoom = this.viewport.scale.x;
    this.area = area;
    this.overlays = overlays;
    this.configureZoom();
    this.viewport.scale.set(zoom);
    if (refit && wasFitted) this.fit(refit === 'animate' || transitioning);
    else {
      this.panBounds.stopTransition();
      this.panBounds.retain();
    }
  }

  setTileBounds(bounds: ScreenArea | undefined): void {
    this.tileBounds = bounds;
  }

  fitBbox(bbox: Bbox, releaseBbox: Bbox, hexes: readonly Point[] = [], animate = false): void {
    this.bounds = mapBounds(bbox);
    this.releaseBounds = this.tileBounds ?? mapBounds(releaseBbox);
    this.fitHexes = hexes;
    this.configureZoom();
    this.fit(animate);
  }

  private boundsCentre(): Point {
    const { left, top, right, bottom } = this.bounds!;
    return [(left + right) / 2, (top + bottom) / 2];
  }

  private fitPosition() {
    const { left, top, right, bottom } = this.fitArea;
    const [x, y] = this.boundsCentre();
    return {
      x: (left + right) / 2 - x * this.fitZoom,
      y: (top + bottom) / 2 - y * this.fitZoom,
      zoom: this.fitZoom,
    };
  }

  fit(animate = false): void {
    if (!this.bounds) return;
    this.inertia?.reset();
    const target = this.fitPosition();
    if (animate && 'plugins' in this.viewport) {
      this.panBounds.transitionTo(target);
      return;
    }
    this.viewport.setZoom(this.fitZoom);
    this.viewport.position.set(target.x, target.y);
    this.panBounds.reset();
  }

  private configureZoom(): void {
    if (!this.bounds || !this.releaseBounds) return;
    const { left, right, top, bottom } = this.bounds;
    const fit = mapFit(this.area, this.overlays, right - left, bottom - top, this.fitHexes);
    this.fitZoom = fit.zoom;
    this.fitArea = fit.area;
    const world = this.releaseBounds;
    const { zoom: minScale } = mapFit(
      fit.area,
      [],
      world.right - world.left,
      world.bottom - world.top,
    );
    this.viewport.clampZoom({
      minScale: Math.min(minScale, this.fitZoom),
      maxScale: Math.max(240, this.fitZoom * 8),
    });
    this.panBounds.setBounds({
      world,
      fittedWorld: this.bounds,
      workspace: this.area,
      fitArea: fit.area,
      fitZoom: fit.zoom,
      // Centre-to-edge distances in the viewport's unit hex grid.
      insetX: this.tileBounds ? 0.5 : 0,
      insetY: this.tileBounds ? RADIUS / WIDTH : 0,
    });
  }

  getView(): MapView {
    const { x, y } = this.viewport.center;
    return { x: x * WIDTH, y: -y * WIDTH, zoom: this.viewport.scale.x };
  }

  setView(view: MapView): void {
    this.panBounds.stopTransition();
    this.inertia?.reset();
    this.viewport.setZoom(view.zoom);
    this.viewport.moveCenter(...mapPoint(view.x, view.y));
    this.panBounds.reset();
  }

  frame(point: Point, zoom: number, area: ScreenArea): void {
    this.panBounds.stopTransition();
    this.inertia?.reset();
    this.viewport.setZoom(zoom);
    const [x, y] = mapPoint(...point);
    const scale = this.viewport.scale.x;
    this.viewport.position.set(
      (area.left + area.right) / 2 - x * scale,
      (area.top + area.bottom) / 2 - y * scale,
    );
    // Keep an intentional framing at the coverage edge, as with revealing a selection.
    this.panBounds.retain();
  }

  setPanInertia(enabled: boolean): void {
    this.inertiaEnabled = enabled;
    const inertia = this.inertia;
    if (!inertia || inertia.paused === !enabled) return;
    inertia.reset();
    if (enabled) inertia.resume();
    else inertia.pause();
  }

  zoomBy(factor: number): void {
    this.interruptRefit();
    const { left, right, top, bottom } = this.fitArea;
    const anchor = this.viewport.toWorld((left + right) / 2, (top + bottom) / 2);
    this.viewport.setZoom(this.viewport.scale.x * factor);
    this.moveToAreaCenter(anchor.x, anchor.y);
  }

  private moveToAreaCenter(x: number, y: number): void {
    const { left, top, right, bottom } = this.fitArea;
    const { screenWidth, screenHeight } = this.viewport;
    const zoom = this.viewport.scale.x;
    const target = this.panBounds.limit(
      (left + right) / 2 - x * zoom,
      (top + bottom) / 2 - y * zoom,
    );
    this.viewport.moveCenter(
      (screenWidth / 2 - target.x) / zoom,
      (screenHeight / 2 - target.y) / zoom,
    );
    this.panBounds.reset();
  }

  reveal(
    world: Point,
    area: ScreenArea,
    overlays: readonly ScreenArea[],
    landmark?: LandmarkClearance,
  ): void {
    const [x, y] = mapPoint(...world);
    const target = this.panBounds.fitTarget;
    if (this.bounds && (target || this.isFitted)) {
      const [cx, cy] = this.boundsCentre();
      // All full-coverage hexes already clear the controls in the fitted view.
      if (
        this.fitHexes.some(
          ([hx, hy]) => Math.abs(hx - (x - cx)) < 1e-9 && Math.abs(hy - (y - cy)) < 1e-9,
        )
      )
        return;
    }
    const {
      x: left,
      y: top,
      zoom,
    } = target ?? {
      x: this.viewport.x,
      y: this.viewport.y,
      zoom: this.viewport.scale.x,
    };
    const [dx, dy] = revealOffset(
      [left + x * zoom, top + y * zoom],
      zoom,
      area,
      overlays,
      landmark,
    );
    if (dx === 0 && dy === 0) return;
    if (target) {
      this.panBounds.transitionTo({ x: left + dx, y: top + dy, zoom });
      return;
    }
    this.inertia?.reset();
    this.viewport.position.set(this.viewport.x + dx, this.viewport.y + dy);
    if ('plugins' in this.viewport) this.viewport.dirty = true;
    this.panBounds.retain();
  }

  /** Centres a Wonder directory selection and reports any remaining pan clamp. */
  centreWonder(world: Point, area: ScreenArea, overlays: readonly ScreenArea[]): boolean {
    this.panBounds.stopTransition();
    this.inertia?.reset();
    const [x, y] = mapPoint(...world);
    const centre: Point = [(area.left + area.right) / 2, (area.top + area.bottom) / 2];
    const target = () => {
      const zoom = this.viewport.scale.x;
      const [dx, dy] = revealOffset(centre, zoom, area, overlays);
      const left = centre[0] + dx - x * zoom;
      const top = centre[1] + dy - y * zoom;
      const position = this.panBounds.limit(left, top);
      return { position, clamped: Math.hypot(position.x - left, position.y - top) > 0.5 };
    };

    let result = target();
    if (result.clamped && this.viewport.scale.x < MIN_WONDER_ZOOM) {
      this.viewport.setZoom(MIN_WONDER_ZOOM);
      result = target();
    }
    this.viewport.position.copyFrom(result.position);
    if ('plugins' in this.viewport) this.viewport.dirty = true;
    this.panBounds.retain();
    return result.clamped;
  }

  screenToWorld(screenX: number, screenY: number): Point {
    const { x, y } = this.viewport.toWorld(screenX, screenY);
    return [x * WIDTH, -y * WIDTH];
  }

  resize(width: number, height: number): void {
    const keepScreenFit = this.panBounds.fitTarget || this.isFitted;
    const zoom = this.viewport.scale.x;
    const dx = (width - this.viewport.screenWidth) / 2;
    const dy = (height - this.viewport.screenHeight) / 2;
    this.viewport.resize(width, height);
    this.viewport.scale.set(zoom);
    // An overview stays centred in the old layout until setVisibleArea measures the new one.
    if (!keepScreenFit) this.viewport.position.set(this.viewport.x + dx, this.viewport.y + dy);
    this.panBounds.retain();
  }
}
