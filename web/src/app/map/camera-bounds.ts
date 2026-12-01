import { Point, type PointData } from 'pixi.js';
import type { Viewport } from 'pixi-viewport';
import type { FrameViewport } from './frame-viewport';
import type { ScreenArea } from './place-labels';

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

interface PanLimits {
  world: ScreenArea;
  fittedWorld: ScreenArea;
  workspace: ScreenArea;
  fitArea: ScreenArea;
  fitZoom: number;
  insetX: number;
  insetY: number;
}

type CameraPosition = PointData & { zoom: number };

const FIT_TRANSITION_MS = 180;

/** Runs after gesture, animation and inertia plugins, and after manual moves. */
export class CameraBounds {
  private bounds?: PanLimits;
  private restingPosition?: CameraPosition;
  private transition?: { from: CameraPosition; to: CameraPosition; elapsed: number };

  constructor(private parent: Viewport | FrameViewport) {}

  attach(viewport: Viewport): void {
    this.parent = viewport;
  }

  setBounds(bounds: PanLimits): void {
    this.bounds = bounds;
  }

  /** Keep a layout- or selection-driven position until the next camera gesture. */
  retain(): void {
    const { x, y, scale } = this.parent;
    this.restingPosition = { x, y, zoom: scale.x };
  }

  get fitTarget(): CameraPosition | undefined {
    return this.transition?.to;
  }

  transitionTo(to: CameraPosition): void {
    const { x, y, scale } = this.parent;
    this.transition = { from: { x, y, zoom: scale.x }, to, elapsed: 0 };
  }

  stopTransition(): void {
    if (!this.transition) return;
    this.transition = undefined;
    this.retain();
  }

  limit(x: number, y: number): PointData {
    return this.limitPosition(x, y, false);
  }

  private limitPosition(x: number, y: number, wheel: boolean, previous?: PointData): PointData {
    if (!this.bounds) return { x, y };
    const { world, fittedWorld, workspace, fitArea, fitZoom, insetX, insetY } = this.bounds;
    const zoom = this.parent.scale.x;
    const zoomed = zoom > fitZoom;
    const area = zoomed ? workspace : fitArea;
    // At detail scale the edge stop allows a half hex beyond the workspace.
    const progress = clamp((zoom / fitZoom - 1) * 2, 0, 1);
    const axis = (
      translation: number,
      start: 'left' | 'top',
      end: 'right' | 'bottom',
      inset: number,
      previous?: number,
    ) => {
      const worldStart = (world[start] + progress * inset) * zoom;
      const worldEnd = (world[end] - progress * inset) * zoom;
      const atStart = area[start] - worldStart;
      const atEnd = area[end] - worldEnd;
      // A drag can close a margin left by wheel zoom or selection without widening it.
      const clampAxis = (value: number, min: number, max: number) =>
        clamp(value, Math.min(min, previous ?? min), Math.max(max, previous ?? max));
      if (zoomed) {
        if (atStart < atEnd) {
          const centre = (worldStart + worldEnd) / 2;
          return clampAxis(translation, area[start] - centre, area[end] - centre);
        }
        if (wheel) {
          // A cursor-anchored wheel step can cross the size threshold before the map
          // covers the workspace. Keep at least half the workspace covered on this axis.
          const centre = (area[start] + area[end]) / 2;
          return clamp(translation, centre - worldEnd, centre - worldStart);
        }
        return clampAxis(translation, atEnd, atStart);
      }
      if (zoom === fitZoom) {
        const fittedCentre = ((fittedWorld[start] + fittedWorld[end]) * zoom) / 2;
        const centred = (area[start] + area[end]) / 2 - fittedCentre;
        if (worldEnd - worldStart <= workspace[end] - workspace[start]) {
          return clampAxis(translation, centred, centred);
        }
        return clampAxis(translation, Math.min(atEnd, centred), Math.max(atStart, centred));
      }
      return clampAxis(translation, Math.min(atStart, atEnd), Math.max(atStart, atEnd));
    };
    return {
      x: axis(x, 'left', 'right', insetX, previous?.x),
      y: axis(y, 'top', 'bottom', insetY, previous?.y),
    };
  }

  move(): boolean {
    if (!this.transition) this.applyLimit(false);
    return false;
  }

  down(): boolean {
    this.stopTransition();
    return false;
  }

  wheel(): boolean {
    this.stopTransition();
    if ('plugins' in this.parent) this.parent.plugins.get('decelerate')?.reset();
    this.applyLimit(true);
    return false;
  }

  reset(): void {
    this.stopTransition();
    this.restingPosition = undefined;
    this.applyLimit(false);
  }

  update(elapsed: number): void {
    const transition = this.transition;
    if (transition) {
      transition.elapsed += elapsed;
      const { from, to } = transition;
      const progress = Math.min(1, transition.elapsed / FIT_TRANSITION_MS);
      if (progress === 1) {
        this.parent.scale.set(to.zoom);
        this.parent.position.set(to.x, to.y);
        this.stopTransition();
      } else {
        const ease = 1 - (1 - progress) ** 3;
        this.parent.scale.set(from.zoom + (to.zoom - from.zoom) * ease);
        this.parent.position.set(from.x + (to.x - from.x) * ease, from.y + (to.y - from.y) * ease);
      }
      return;
    }
    this.applyLimit(false);
  }

  private applyLimit(wheel: boolean): void {
    const viewport = this.parent;
    const zoom = viewport.scale.x;
    const previous =
      !wheel && this.restingPosition?.zoom === zoom ? this.restingPosition : undefined;
    const { x, y } = this.limitPosition(viewport.x, viewport.y, wheel, previous);
    this.restingPosition = wheel || previous ? { x, y, zoom } : undefined;
    if (x === viewport.x && y === viewport.y) return;
    const original = new Point(viewport.x, viewport.y);
    const inertia = 'plugins' in viewport ? viewport.plugins.get('decelerate', true) : undefined;
    // The clamp events also correct pixi-viewport's latest drag velocity sample.
    if (x !== original.x) {
      viewport.x = x;
      if (inertia) inertia.x = 0;
      if ('plugins' in viewport) viewport.emit('moved', { viewport, original, type: 'clamp-x' });
    }
    if (y !== original.y) {
      viewport.y = y;
      if (inertia) inertia.y = 0;
      if ('plugins' in viewport) viewport.emit('moved', { viewport, original, type: 'clamp-y' });
    }
  }
}
