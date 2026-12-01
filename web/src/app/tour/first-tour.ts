import { computed, signal, type Signal, type WritableSignal } from '@angular/core';
import { center, WIDTH, type Bbox } from '../core/grid/grid';
import type { Release } from '../core/release/release';
import { RIESENRAD_ID } from '../eggs/riesenrad-id';
import { FIRST_TOUR } from './tour-entry';

export const VIENNA = 'AT:gem:2026:90001';
export const FIELD = '634_649';
export type Stop = 0 | 1 | 2 | 3 | 4 | 5;
export type Decision = 'dismissed' | 'done';

export class FirstTour {
  readonly demo: WritableSignal<boolean>;
  readonly stop = signal<Stop | null>(null);
  readonly paused = signal(false);
  readonly factsHidden = signal(false);
  readonly story = computed(() => !this.paused() && (this.stop() === 4 || this.stop() === 5));
  readonly wheel = computed(() =>
    this.release()?.wonders?.find((entry) => entry.id === RIESENRAD_ID),
  );
  readonly tile = computed(() => this.release()?.tiles.byKey.get(FIELD));
  readonly city = computed(() => {
    const release = this.release();
    return release?.explorer && release.units.find(({ id }) => id === VIENNA)?.id;
  });

  constructor(
    private readonly window: Window,
    private readonly release: Signal<Release | null>,
    demo: boolean,
  ) {
    this.demo = signal(demo);
  }

  go(stop: Stop): void {
    this.stop.set(stop);
    this.factsHidden.set(false);
    this.paused.set(false);
  }

  navigate(stop: Stop, release: Release) {
    this.go(stop);
    const population = stop >= 1 && stop <= 3;
    const lens = release.lenses.find((lens) =>
      population ? lens.id === 'population' : lens.metric === 'terrain.class',
    );
    const city = stop === 3 ? this.city() : undefined;
    const station =
      stop === 4
        ? this.wheel()?.sites[0]?.tile
        : stop === 2 || stop === 3
          ? this.tile()
          : undefined;
    return {
      lens,
      city,
      station,
      tile: stop === 3 && !city ? null : (station ?? null),
      fit: stop === 0 || stop === 1 || stop === 5,
    };
  }

  stationBounds(stop: Stop, tile: number): Bbox | undefined {
    const release = this.release();
    if (!release) return;
    const wheel = stop === 4 ? this.wheel()?.sites[0] : undefined;
    if (wheel) {
      const { x, y } = wheel;
      // The sprite rises above its foot at the published site.
      return [x - 1.3 * WIDTH, y - 0.2 * WIDTH, x + 1.3 * WIDTH, y + 0.6 * WIDTH];
    }
    const [x, y] = center(release.tiles.q[tile], release.tiles.r[tile]);
    return [x - 4.5 * WIDTH, y - 1.75 * WIDTH, x + 4.5 * WIDTH, y + 1.75 * WIDTH];
  }

  pause(): void {
    if (this.stop() === 0 && !this.demo()) this.stop.set(null);
    else if (this.stop() !== null) this.paused.set(true);
  }

  end(decision: Decision): void {
    this.stop.set(null);
    this.paused.set(false);
    if (!this.demo()) {
      try {
        this.window.localStorage.setItem(FIRST_TOUR, decision);
      } catch {
        // The current page already holds the decision when storage is denied.
      }
    }
    this.demo.set(false);
  }
}
