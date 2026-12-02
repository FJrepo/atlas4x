import { DestroyRef, effect, inject, type Signal } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { AtlasLink } from '../core/atlas-link';
import { ReleaseState } from '../core/release/release-state';
import { Theme } from '../core/theme';
import type { LandmarkHit } from './landmarks/pixi-landmarks';
import type { MapRenderer, MapView } from './map-renderer';
import { MapScene } from './map-scene';
import { MapViewport } from './map-viewport';

interface Size {
  width: number;
  height: number;
}

interface AtlasHook {
  ready: boolean;
  releaseId: string | null;
  lens: string | null;
  selected: string | null;
  tileCount: number;
  corridorsVisible: boolean;
  crossingCount: number;
  viewport: Size;
  canvas: Size;
  debugFill(index: number): string | null;
  readonly renderedFrames: number;
  readonly lineIdle: boolean;
  readonly lineChunks?: MapRenderer['lineChunks'];
  readonly labelIdle: boolean;
  readonly isRefitting: boolean;
  readonly bufferBytes: MapRenderer['bufferBytes'] | undefined;
  readonly view: MapView | undefined;
  /** Place labels shown for the current view, in placement order. */
  readonly visibleLabels: readonly string[];
  readonly visibleBannerChips: readonly string[];
  setBenchmarkView?(view: MapView): void;
  readonly explorerTiles: readonly number[];
  theme: 'light' | 'dark';
  readonly terrainArtVisible: boolean;
  /** Terrain art source (baked Blender atlases or the procedural placeholder), tiers and texture bytes. */
  readonly terrainArt: MapRenderer['terrainArtStatus'] | null;
  readonly stateBordersVisible: boolean;
  /** Place labels drawn as town banners for the current view. */
  readonly visibleBanners: readonly string[];
  readonly visiblePlaceTargets: MapRenderer['visiblePlaceTargets'];
  readonly visibleRouteShields: MapRenderer['visibleRouteShields'];
  /** Landmark sprites and park names drawn for the current view, with their screen boxes (CSS px). */
  readonly visibleLandmarks: readonly LandmarkHit[];
  /** Landmark atlas sizes loaded so far. */
  readonly landmarkAtlases: readonly number[];
  /** The relief layer once loaded (level, mode, resident tiles, texture bytes), else null. */
  readonly relief: MapRenderer['reliefStatus'];
  /** Hexes and tokens of the yield pip layer after the last placement. */
  readonly yieldPips: MapRenderer['yieldPips'];
}

declare global {
  interface Window {
    __atlas?: AtlasHook;
  }
}

export function publishAtlasHook(
  canvas: () => HTMLElement,
  selection: Signal<string | null>,
): void {
  const window = inject(DOCUMENT).defaultView!;
  const map = inject(MapViewport);
  const scene = inject(MapScene);
  const state = inject(ReleaseState);
  const link = inject(AtlasLink);
  const theme = inject(Theme);
  inject(DestroyRef).onDestroy(() => {
    delete window.__atlas;
  });
  const benchmark = new URLSearchParams(window.location.search).has('benchmark');
  effect(() => {
    window.__atlas = {
      ready: map.ready(),
      releaseId: state.release()?.manifest.releaseId ?? link.initial.releaseId,
      lens: scene.activeLens()?.id ?? null,
      selected: selection() ?? null,
      tileCount: state.release()?.tiles.count ?? 0,
      corridorsVisible: scene.corridorsVisible(),
      crossingCount: scene.crossingCount(),
      get viewport() {
        const element = canvas();
        return { width: element.clientWidth, height: element.clientHeight };
      },
      get canvas() {
        return map.ready() ? map.renderer!.canvasSize : { width: 0, height: 0 };
      },
      get lineIdle() {
        return map.renderer?.lineIdle ?? false;
      },
      get labelIdle() {
        return map.labelIdle;
      },
      get isRefitting() {
        return map.renderer?.camera.isRefitting ?? false;
      },
      get renderedFrames() {
        return map.renderer?.renderedFrames ?? 0;
      },
      get bufferBytes() {
        return map.renderer?.bufferBytes;
      },
      get view() {
        return map.ready() ? map.renderer?.camera.getView() : undefined;
      },
      get visibleLabels() {
        return map.renderer?.visibleLabels ?? [];
      },
      get lineChunks() {
        return benchmark ? map.renderer?.lineChunks : undefined;
      },
      ...(benchmark && {
        setBenchmarkView: (view: MapView) => map.renderer?.camera.setView(view),
      }),
      get explorerTiles() {
        return map.renderer?.unitOutline ?? [];
      },
      theme: theme.theme(),
      get terrainArt() {
        return map.renderer?.terrainArtStatus ?? null;
      },
      get terrainArtVisible() {
        return map.renderer?.terrainArtVisible ?? false;
      },
      get stateBordersVisible() {
        return map.renderer?.stateBordersVisible ?? false;
      },
      get visibleBannerChips() {
        return map.renderer?.visibleBannerChips ?? [];
      },
      get visibleBanners() {
        return map.renderer?.visibleBanners ?? [];
      },
      get visiblePlaceTargets() {
        return map.renderer?.visiblePlaceTargets ?? [];
      },
      get visibleRouteShields() {
        return map.renderer?.visibleRouteShields ?? [];
      },
      get visibleLandmarks() {
        return map.renderer?.visibleLandmarks ?? [];
      },
      get landmarkAtlases() {
        return map.renderer?.landmarkAtlases ?? [];
      },
      get relief() {
        return map.renderer?.reliefStatus ?? null;
      },
      get yieldPips() {
        return (
          map.renderer?.yieldPips ?? { tiles: 0, tokens: 0, displacedLabels: 0, visible: false }
        );
      },
      debugFill: (index) => map.renderer?.debugFill(index) ?? null,
    };
  });
}
