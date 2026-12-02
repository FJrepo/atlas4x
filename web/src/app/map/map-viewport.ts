import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { fromEvent, map } from 'rxjs';
import { WIDTH, type Bbox, type Point } from '../core/grid/grid';
import { I18n } from '../core/i18n/i18n';
import type { Release } from '../core/release/release';
import { coverageBounds, fitHexes, mapFit, tileBounds } from './map-fit';
import type { LandmarkHit } from './landmarks/pixi-landmarks';
import type { MapPick, MapRenderer, MapView } from './map-renderer';
import type { PlaceLabelTarget, ScreenArea } from './place-labels';
import type { RouteSign } from './route-style';
import { scaleBar } from './scale-bar';

export function tooltipPosition(
  x: number,
  y: number,
  width: number,
  height: number,
  area: ScreenArea,
): { left: number; top: number } {
  const left = x + 12 + width <= area.right ? x + 12 : x - width - 12;
  const top = y + 15 + height <= area.bottom ? y + 15 : y - height - 12;
  return { left: Math.max(area.left, left), top: Math.max(area.top, top) };
}

const sameArea = (a: ScreenArea | undefined, b: ScreenArea | undefined): boolean =>
  a === b ||
  (!!a &&
    !!b &&
    a.left === b.left &&
    a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom);
const mapControls = '.map-tools, .legend, .compass-rose';
const tourNote = 'app-tour-guide .note';

export function phoneTourArea(
  area: ScreenArea,
  note: ScreenArea,
  controls: readonly ScreenArea[],
): ScreenArea {
  const top = Math.max(area.top, note.bottom);
  const bottom = controls.reduce((edge, control) => Math.min(edge, control.top), area.bottom);
  // In cramped layouts the guide can expand over most of the map.
  return bottom > top ? { ...area, top, bottom } : area;
}

@Injectable()
export class MapViewport {
  private readonly window = inject(DOCUMENT).defaultView!;
  // Keep these queries aligned with the toolbar's responsive layouts.
  readonly phoneControls = this.matches('(max-width: 640px)');
  readonly shortScreen = this.matches('(max-height: 32rem)');
  readonly compactWorkspace = computed(() => this.phoneControls() || this.shortScreen());
  readonly desktopDock = this.matches('(min-width: 76rem)');

  private matches(query: string) {
    const media = this.window.matchMedia(query);
    return toSignal(
      fromEvent<MediaQueryListEvent>(media, 'change').pipe(map((event) => event.matches)),
      {
        initialValue: media.matches,
      },
    );
  }

  private readonly destroyRef = inject(DestroyRef);
  private readonly i18n = inject(I18n);
  private readonly pointerEvents = new AbortController();
  private workspace?: HTMLElement;
  private canvas?: HTMLElement;
  private tooltip?: HTMLElement;
  private layoutObserver?: ResizeObserver;
  private tooltipObserver?: ResizeObserver;
  private tooltipSize = { width: 0, height: 0 };
  private observedOverlays = new Set<Element>();
  private drawer: Element | null = null;
  private phoneSheetRevision?: number;
  private phoneTourRevision?: number;
  private layout: readonly ScreenArea[] = [];
  private readonly visibleArea = signal<ScreenArea | undefined>(undefined, { equal: sameArea });
  private fitBounds?: Bbox;
  private fittingCoverage = false;
  private coverageHexes: readonly Point[] = [];
  private hoverFrame?: number;
  private hoverPointer?: { x: number; y: number };
  private onResize?: () => void;
  private releaseBounds?: Bbox;
  renderer?: MapRenderer;
  readonly ready = signal(false);
  readonly view = signal<MapView | undefined>(undefined);
  readonly routeLines = signal<readonly RouteSign[]>([], {
    equal: (a, b) => a.length === b.length && a.every((layer, i) => layer === b[i]),
  });
  readonly visibleBounds = computed<Bbox | undefined>(() => {
    const area = this.visibleArea();
    if (!this.ready() || !area || area.left >= area.right || area.top >= area.bottom) return;
    this.view();
    const camera = this.renderer!.camera;
    const [west, north] = camera.screenToWorld(area.left, area.top);
    const [east, south] = camera.screenToWorld(area.right, area.bottom);
    return [west, south, east, north];
  });
  get labelIdle(): boolean {
    return this.renderer?.labelIdle ?? false;
  }
  readonly hoverIndex = signal<number | null>(null);
  readonly hoverPlace = signal<PlaceLabelTarget | undefined>(undefined);
  readonly placeBadges = signal<readonly string[]>([], {
    equal: (a, b) => a.length === b.length && a.every((badge, i) => badge === b[i]),
  });
  /** The landmark sprite or park name under the pointer. */
  readonly hoverLandmark = signal<LandmarkHit | null>(null);
  readonly riesenradTarget = signal<LandmarkHit | null>(null, {
    equal: (a, b) =>
      a === b ||
      (!!a &&
        !!b &&
        a.key === b.key &&
        a.name === b.name &&
        a.tile === b.tile &&
        sameArea(a.box, b.box)),
  });
  readonly mapScale = computed(() => {
    const view = this.view();
    return view ? scaleBar(view.zoom, this.i18n.language(), this.phoneControls()) : null;
  });

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.clearHover();
      this.pointerEvents.abort();
      this.layoutObserver?.disconnect();
      this.tooltipObserver?.disconnect();
      this.renderer?.destroy();
    });
  }

  async initialize(
    PixiMapRenderer: (typeof import('./pixi-map-renderer'))['PixiMapRenderer'],
    canvas: HTMLElement,
    workspace: HTMLElement,
    tooltip: HTMLElement,
    onPick: MapPick,
    onLayerError: (error: unknown, recovered?: boolean) => void,
    onResize: () => void,
  ): Promise<MapRenderer | undefined> {
    this.canvas = canvas;
    this.workspace = workspace;
    this.tooltip = tooltip;
    this.tooltipObserver = new ResizeObserver(([entry]) => {
      const size = entry.borderBoxSize[0];
      this.tooltipSize = { width: size.inlineSize, height: size.blockSize };
      this.positionTooltip();
    });
    this.tooltipObserver.observe(tooltip, { box: 'border-box' });
    this.onResize = onResize;
    this.renderer = new PixiMapRenderer(
      onPick,
      (view) => {
        if (!this.ready()) return;
        const previous = this.view();
        const panning =
          previous?.zoom === view.zoom && (previous.x !== view.x || previous.y !== view.y);
        const repick = this.hoverFrame !== undefined || !panning;
        this.view.set(view);
        this.hideHover();
        // Pick after zoom or layout has updated the labels and map hit targets.
        if (repick) this.queueHover();
      },
      onLayerError,
      (lines) => this.routeLines.set(lines),
      (target) => this.riesenradTarget.set(target),
      (badges) => this.placeBadges.set(badges),
    );
    await this.renderer.init(canvas);
    return this.destroyRef.destroyed ? undefined : this.renderer;
  }

  finish(release: Release, region: readonly number[] | undefined, initial: MapView | null): void {
    this.measureLayout(false);
    this.fitBounds = coverageBounds(release.tiles, release.fogTiles) ?? release.manifest.bbox;
    this.coverageHexes = fitHexes(release.tiles, release.fogTiles, this.fitBounds);
    this.releaseBounds = release.manifest.bbox;
    const bounds = region && tileBounds(release.tiles, region);
    this.fit(bounds);
    if (initial) this.renderer?.camera.setView(initial);

    this.layoutObserver = new ResizeObserver((entries) => {
      const previous = this.layout[0];
      const changed = this.measureLayout(true);
      if (
        !sameArea(previous, this.layout[0]) ||
        (changed && this.phoneSheetRevision !== undefined) ||
        entries.some(({ target }) => target.matches('.inspector'))
      )
        this.onResize?.();
    });
    this.layoutObserver.observe(this.workspace!);
    this.layoutObserver.observe(this.canvas!);
    this.observeOverlays();
    const options = { signal: this.pointerEvents.signal, passive: true };
    this.canvas!.addEventListener('pointermove', this.moveHover, options);
    this.canvas!.addEventListener('pointerleave', this.leaveHover, options);
    this.canvas!.addEventListener('pointerdown', this.pressHover, options);
    this.canvas!.addEventListener('wheel', this.trackHover, options);
  }

  private observeOverlays(): void {
    const observer = this.layoutObserver;
    if (!observer) return;
    const overlays = new Set(
      this.workspace!.parentElement!.querySelectorAll(`${mapControls}, ${tourNote}, .inspector`),
    );
    for (const overlay of this.observedOverlays) {
      if (!overlays.has(overlay)) observer.unobserve(overlay);
    }
    for (const overlay of overlays) {
      if (!this.observedOverlays.has(overlay)) observer.observe(overlay);
    }
    this.observedOverlays = overlays;
  }

  fit(bounds = this.fitBounds, animate = false): void {
    if (!bounds || !this.releaseBounds) return;
    this.fittingCoverage = bounds === this.fitBounds;
    this.renderer?.camera.fitBbox(
      bounds,
      this.releaseBounds,
      this.fittingCoverage ? this.coverageHexes : undefined,
      animate,
    );
  }

  get phoneTourViewRevision(): number | undefined {
    return this.phoneTourRevision;
  }

  refitAfterPhoneTour(revision: number): void {
    this.measureLayout(false);
    if (this.renderer!.camera.canRefit(revision)) this.fit(undefined, this.animateFit);
  }

  private get animateFit(): boolean {
    return !this.window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  frameBounds([west, south, east, north]: Bbox, maxZoom = Infinity): void {
    this.measureLayout(false);
    const [workspace, ...overlays] = this.layout;
    const note = !this.phoneControls() ? this.boxes(this.workspace!, tourNote)[0] : undefined;
    const lane =
      note && workspace.right - note.right >= (workspace.right - workspace.left) / 3
        ? { ...workspace, left: note.right }
        : workspace;
    const fit = mapFit(lane, overlays, (east - west) / WIDTH, (north - south) / WIDTH);
    this.renderer!.camera.frame(
      [(west + east) / 2, (south + north) / 2],
      Math.min(maxZoom, fit.zoom),
      fit.area,
    );
  }

  /** Capture a drawn sprite relative to the selected hex before the inspector resizes the map. */
  landmarkFootprint(point: Point, wonderId: string, tile: number): ScreenArea | undefined {
    const renderer = this.renderer;
    const sprite = renderer?.visibleLandmarks.find(
      (hit) => hit.wonderId === wonderId && hit.tile === tile && hit.site,
    );
    if (!sprite || !renderer) return;
    const camera = renderer.camera;
    const [west, north] = camera.screenToWorld(0, 0);
    const scale = camera.getView().zoom / WIDTH;
    const x = (point[0] - west) * scale;
    const y = (north - point[1]) * scale;
    const { left, right, top, bottom } = sprite.box;
    // Leave the same clearance as landmark placement at the workspace edge.
    return { left: left - x - 2, right: right - x + 2, top: top - y - 2, bottom: bottom - y + 2 };
  }

  reveal(point: Point, footprint?: ScreenArea): void {
    const map = this.workspace!;
    if (!map.checkVisibility({ visibilityProperty: true })) return;
    const workspace = map.parentElement!;
    const space = map.getBoundingClientRect();
    const { left, right } = space;
    const { top, bottom, right: workspaceRight } = workspace.getBoundingClientRect();
    // Short desktop inspectors leave usable canvas below the panel.
    const strip = this.phoneInspectorArea(space);
    const area = strip ?? { left, top, right: Math.max(right, workspaceRight), bottom };
    const overlays = this.boxes(workspace, `${mapControls}, .inspector, app-explorer-panel`);
    const camera = this.renderer!.camera;
    camera.reveal(
      point,
      area,
      overlays,
      footprint ? { area: strip ?? space, footprint } : undefined,
    );

    // At close zoom a full hex can exceed the strip. Keep its centre clear of the controls.
    if (strip) {
      const { zoom } = camera.getView();
      const [west, north] = camera.screenToWorld(0, 0);
      const x = ((point[0] - west) * zoom) / WIDTH;
      const y = ((north - point[1]) * zoom) / WIDTH;
      const coversCentre = ({ left, top, right, bottom }: ScreenArea) =>
        x > left && x < right && y > top && y < bottom;
      if (!coversCentre(strip) || overlays.some(coversCentre)) {
        camera.frame(point, zoom, mapFit(strip, overlays, 1, 1).area);
      }
    }
  }

  centreWonder(point: Point, tile: number): void {
    if (!this.workspace!.checkVisibility({ visibilityProperty: true })) return;
    const [area, ...overlays] = this.layout;
    const renderer = this.renderer!;
    const strip = this.phoneInspectorArea(area);
    if (renderer.camera.centreWonder(point, strip ?? area, overlays)) {
      renderer.pulseClampedSelection(tile);
    }
  }

  private phoneInspectorArea(space: ScreenArea): ScreenArea | undefined {
    if (!this.phoneControls() || this.shortScreen()) return undefined;
    const workspace = this.workspace!.parentElement!;
    if (workspace.matches('.touring, .explorer-open, .riesenrad-open')) return undefined;
    const sheet = workspace.querySelector('#atlas-inspector');
    if (!sheet) return undefined;
    const top = this.boxes(this.workspace!, '.map-tools, [appMapLegend]').reduce(
      (edge, control) => Math.max(edge, control.bottom),
      space.top,
    );
    const bottom = sheet.getBoundingClientRect().top;
    return bottom > top ? { left: space.left, right: space.right, top, bottom } : undefined;
  }

  private boxes(root: Element, selector: string): DOMRect[] {
    return Array.from(root.querySelectorAll(selector), (node) =>
      node.getBoundingClientRect(),
    ).filter(({ width, height }) => width > 0 && height > 0);
  }

  measureLayout(refit: boolean): boolean {
    const space = this.workspace!.getBoundingClientRect();
    const workspace = {
      left: space.left,
      top: space.top,
      right: space.right,
      bottom: space.bottom,
    };
    this.renderer!.resize();
    this.observeOverlays();
    const controls = this.boxes(this.workspace!, mapControls);
    const [note] = this.boxes(this.workspace!, tourNote);
    const overlays = note ? [...controls, note] : controls;
    const area =
      note && this.phoneControls() ? phoneTourArea(workspace, note, controls) : workspace;
    const shell = this.workspace!.parentElement!;
    const drawer = shell.querySelector('.inspector');
    const drawerChanged = drawer !== this.drawer;
    this.drawer = drawer;
    const phone = this.phoneControls() && !this.shortScreen();
    const camera = this.renderer!.camera;
    const revision = camera.userViewRevision;
    this.phoneTourRevision = phone && note ? (this.phoneTourRevision ?? revision) : undefined;
    const phoneSheet = phone && (drawer || shell.classList.contains('explorer-open'));
    const sheetRevision = this.phoneSheetRevision;
    const sheetClosed = phone && !phoneSheet && sheetRevision !== undefined;
    const restorePhoneFit = sheetClosed && !note && camera.canRefit(sheetRevision);
    this.phoneSheetRevision = phoneSheet ? (this.phoneSheetRevision ?? revision) : undefined;
    const layout = [area, ...overlays];
    if (
      this.layout.length === layout.length &&
      this.layout.every((box, i) => sameArea(box, layout[i]))
    ) {
      if (restorePhoneFit) camera.fit(this.animateFit);
      return false;
    }
    this.layout = layout;
    this.visibleArea.set(area);
    this.renderer!.setLabelExclusions(overlays);
    const sideDrawerChanged = drawerChanged && !this.compactWorkspace() && this.fittingCoverage;
    camera.setVisibleArea(
      area,
      overlays,
      refit &&
        !sheetClosed &&
        (!drawerChanged || sideDrawerChanged) &&
        (sideDrawerChanged && this.animateFit ? 'animate' : true),
    );
    if (restorePhoneFit) camera.fit(this.animateFit);
    return true;
  }

  private readonly moveHover = (event: PointerEvent) => {
    if (event.pointerType === 'touch' || event.buttons) return;
    this.trackHover(event);
  };

  private readonly trackHover = ({ clientX: x, clientY: y }: MouseEvent) => {
    this.hoverPointer = { x, y };
    this.queueHover();
  };

  private queueHover(): void {
    if (!this.hoverPointer) return;
    this.hoverFrame ??= this.window.requestAnimationFrame(() => {
      this.hoverFrame = undefined;
      const { x, y } = this.hoverPointer!;
      if (!this.canvas?.contains(this.canvas.ownerDocument.elementFromPoint(x, y))) {
        this.clearHover();
        return;
      }
      const place = this.renderer?.pickPlace(x, y);
      const landmark = place ? null : (this.renderer?.pickLandmark(x, y) ?? null);
      const index = place?.tile ?? landmark?.tile ?? this.renderer?.pick(x, y) ?? null;
      this.hoverPlace.set(place);
      this.setHoverLandmark(landmark);
      if (this.canvas) this.canvas.style.cursor = place || landmark ? 'pointer' : '';
      if (index !== null) this.positionTooltip();
      this.hoverIndex.set(index);
    });
  }

  private positionTooltip(): void {
    const area = this.layout[0];
    if (!this.tooltip || !this.hoverPointer || !area) return;
    const { x, y } = this.hoverPointer;
    const { width, height } = this.tooltipSize;
    const { left, top } = tooltipPosition(x, y, width, height, area);
    this.tooltip.style.transform = `translate3d(${left}px, ${top}px, 0)`;
  }

  private readonly leaveHover = (event: PointerEvent) => {
    if (event.pointerType !== 'touch') this.clearHover();
  };

  private readonly pressHover = (event: PointerEvent) => {
    if (event.pointerType === 'touch') this.hideHover();
    else this.clearHover();
  };

  private clearHover(): void {
    this.hoverPointer = undefined;
    this.hideHover();
  }

  private hideHover(): void {
    if (this.hoverFrame !== undefined) this.window.cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = undefined;
    this.hoverIndex.set(null);
    this.hoverPlace.set(undefined);
    this.setHoverLandmark(null);
    if (this.canvas) this.canvas.style.cursor = '';
  }

  private setHoverLandmark(landmark: LandmarkHit | null): void {
    if (landmark?.key === this.hoverLandmark()?.key) return;
    this.hoverLandmark.set(landmark);
    this.renderer?.setLandmarkHover(landmark?.key ?? null);
  }
}
