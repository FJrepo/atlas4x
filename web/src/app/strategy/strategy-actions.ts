import { Component, computed, inject, input, linkedSignal } from '@angular/core';
import { tileKey } from '../core/grid/grid';
import { I18n } from '../core/i18n/i18n';
import { ReleaseState } from '../core/release/release-state';
import { MapScene } from '../map/map-scene';
import { strategyText } from './strategy-i18n';
import { sharePercent } from '../core/format';
import { CHOKEPOINT_LENS, closureKey } from './strategy-lenses';

@Component({
  selector: 'app-strategy-actions',
  templateUrl: './strategy-actions.html',
  styleUrl: './strategy-actions.scss',
})
export class StrategyActions {
  readonly tile = input.required<number>();
  protected readonly i18n = inject(I18n);
  protected readonly text = strategyText(this.i18n);
  protected readonly scene = inject(MapScene);
  protected readonly strategy = this.scene.strategy;
  private readonly state = inject(ReleaseState);
  protected readonly choke = computed(() => this.scene.activeLens() === CHOKEPOINT_LENS);
  protected readonly sharePercent = sharePercent;
  protected readonly score = computed(
    () => this.strategy.view()?.choke?.scores.tiles[this.tile()] ?? 0,
  );
  protected readonly corridors = computed(() => {
    if (!this.choke()) return [];
    const release = this.state.release()!;
    const { q, r } = release.tiles;
    return this.strategy.options(release, this.tile()).map((option) => ({
      ...option,
      toward:
        this.state.tile(option.other).municipality ?? tileKey(q[option.other], r[option.other]),
    }));
  });
  protected readonly target = linkedSignal({
    source: () => [this.tile(), this.corridors()] as const,
    computation: ([, options]) => options[0]?.key ?? 'tile',
  });
  protected readonly current = computed(() => {
    const closure = this.strategy.closure();
    return closure ? closureKey(this.state.release()!, closure) : null;
  });
  protected readonly selected = computed(() =>
    this.target() === 'tile'
      ? this.score() > 0
        ? { tile: this.tile() }
        : null
      : (this.corridors().find(({ key }) => key === this.target())?.closure ?? null),
  );
  protected readonly selectedClosed = computed(() => {
    const closure = this.selected();
    return !!closure && this.current() === closureKey(this.state.release()!, closure);
  });

  protected toggle(): void {
    const closure = this.selected();
    if (closure)
      void this.strategy.setClosure(this.state.release()!, this.selectedClosed() ? null : closure);
  }
}
