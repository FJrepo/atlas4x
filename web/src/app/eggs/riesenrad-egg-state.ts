import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import type { Release } from '../core/release/release';
import { ReleaseState } from '../core/release/release-state';
import type { WonderSite } from '../core/release/wonder-features';
import type { LandmarkHit } from '../map/landmarks/pixi-landmarks';
import { tileBounds } from '../map/map-fit';
import { MapViewport } from '../map/map-viewport';
import { RIESENRAD_ID } from './riesenrad-id';
import type { Viewshed } from './riesenrad-viewshed';

type EggState = 'idle' | 'running' | 'unavailable' | Viewshed;
const GESTURE_MS = 2_000;
const CARD_DELAY_MS = 400;

@Injectable()
export class RiesenradEggState {
  private readonly release = inject(ReleaseState);
  private readonly map = inject(MapViewport);
  private readonly window = inject(DOCUMENT).defaultView!;
  private readonly viewsheds = new WeakMap<Release, Viewshed | null>();
  private gesture?: { key: string; start: number; taps: number };
  private pendingCard?: number;
  private active?: AbortController;
  private readonly current = signal<EggState>('idle');
  readonly state = this.current.asReadonly();
  readonly showing = computed(() => this.state() !== 'idle' && this.state() !== 'running');
  readonly visits = signal(0);

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.resetGesture();
      this.active?.abort();
    });
  }

  activate(target: LandmarkHit, openCard: () => void): void {
    const now = this.window.performance.now();
    if (this.gesture?.key !== target.key || now - this.gesture.start > GESTURE_MS) {
      this.resetGesture();
      this.gesture = { key: target.key, start: now, taps: 1 };
      this.queueCard(openCard);
    } else if (++this.gesture.taps === 3) {
      this.resetGesture();
      void this.open(target, openCard);
    } else if (this.pendingCard !== undefined) {
      this.queueCard(openCard);
    }
  }

  private queueCard(openCard: () => void): void {
    // Opening the inspector can move the map. Leave rapid consecutive taps on the same sprite.
    this.window.clearTimeout(this.pendingCard);
    this.pendingCard = this.window.setTimeout(() => {
      this.pendingCard = undefined;
      openCard();
    }, CARD_DELAY_MS);
  }

  resetGesture(): void {
    this.window.clearTimeout(this.pendingCard);
    this.pendingCard = undefined;
    this.gesture = undefined;
  }

  async open(
    target: LandmarkHit | null = this.map.riesenradTarget(),
    revealCard?: () => void,
  ): Promise<void> {
    const release = this.release.release();
    if (!release || this.current() === 'running') return;
    const site = release.wonders?.find(({ id }) => id === RIESENRAD_ID)?.sites[0];
    if (!site) return;
    this.close();
    const run = new AbortController();
    this.active = run;
    this.current.set('running');
    const motion = this.window.matchMedia('(prefers-reduced-motion: reduce)');
    const renderer = this.map.renderer;
    const stopSpin = new AbortController();
    const stopAnimation = () => stopSpin.abort();
    const followMotion = () => {
      if (motion.matches) stopAnimation();
    };
    run.signal.addEventListener('abort', stopAnimation, { once: true });
    motion.addEventListener('change', followMotion);
    const spinning =
      !motion.matches && target
        ? renderer?.spinRiesenrad(target.key, stopSpin.signal).catch(() => undefined)
        : undefined;
    let result: Viewshed | null = null;
    try {
      [result] = await Promise.all([this.viewshed(release, site, run.signal), spinning]);
    } catch {
      // Leave the result drawer usable if this edition's elevation data cannot be read.
    } finally {
      motion.removeEventListener('change', followMotion);
      run.signal.removeEventListener('abort', stopAnimation);
      stopAnimation();
    }
    if (run.signal.aborted || this.release.release() !== release) return;
    // Keep the current camera and landmark placement through the turn. Opening the inspector
    // earlier can refit the overview and hide the wheel behind a banner.
    revealCard?.();
    if (run.signal.aborted) return;
    this.current.set(result ?? 'unavailable');
  }

  close(): void {
    if (this.current() === 'idle') return;
    this.active?.abort();
    this.active = undefined;
    this.current.set('idle');
  }

  frameHorizon(): void {
    const release = this.release.release();
    const result = this.current();
    if (!release || typeof result !== 'object') return;
    const bounds = tileBounds(release.tiles, result.tiles);
    if (bounds) this.map.frameBounds(bounds);
  }

  private async viewshed(release: Release, site: WonderSite, signal: AbortSignal) {
    if (this.viewsheds.has(release)) return this.viewsheds.get(release)!;
    const { loadViewshed } = await import('./riesenrad-viewshed-release');
    signal.throwIfAborted();
    const viewshed = await loadViewshed(release, site, signal);
    signal.throwIfAborted();
    this.viewsheds.set(release, viewshed);
    return viewshed;
  }
}
