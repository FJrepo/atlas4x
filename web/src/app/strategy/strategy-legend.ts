import {
  Component,
  afterNextRender,
  computed,
  inject,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import { formatHeaderGdp } from '../core/release/header-totals';
import { ReleaseState } from '../core/release/release-state';
import { MapScene } from '../map/map-scene';
import { MapViewport } from '../map/map-viewport';
import { strategyText, turnLabel, type StrategyMessage } from './strategy-i18n';
import { MAX_TURNS, POINTS_PER_TURN, REACH } from './movement-graph';
import { CHOKE_BREAKS, chokeSwatches } from './strategy-palette';
import { StrategyRoadNote } from './strategy-road-note';

@Component({
  selector: 'app-strategy-legend',
  imports: [StrategyRoadNote],
  templateUrl: './strategy-legend.html',
  styleUrl: './strategy-legend.scss',
})
export class StrategyLegend {
  readonly chosen = output<number>();
  readonly selected = input(false);
  protected readonly i18n = inject(I18n);
  protected readonly text = strategyText(this.i18n);
  protected readonly turnLabel = turnLabel;
  protected readonly scene = inject(MapScene);
  protected readonly strategy = this.scene.strategy;
  private readonly state = inject(ReleaseState);
  protected readonly turns = Array.from({ length: MAX_TURNS }, (_, i) => i + 1);
  protected readonly topShare = CHOKE_BREAKS[CHOKE_BREAKS.length - 1];
  protected readonly pointsPerTurn = POINTS_PER_TURN;
  protected readonly reachStates = [
    [REACH.beyond, 'strategyBeyond'],
    [REACH.disconnected, 'strategyDisconnected'],
    [REACH.impassable, 'strategyImpassable'],
  ] as const;
  protected readonly swatches = computed(() => chokeSwatches(this.scene.mapTheme()));
  protected readonly origin = computed(() => {
    const origin = this.strategy.view()?.origin;
    if (origin === undefined) return null;
    const { municipality, key } = this.state.tile(origin);
    return municipality ?? key;
  });
  protected readonly sourceImpassable = computed(() => {
    const view = this.strategy.view();
    return view?.origin !== undefined && view.values[view.origin] === REACH.impassable;
  });
  protected readonly placesOpen = linkedSignal({
    source: this.strategy.impact,
    computation: () => false,
  });
  protected readonly placeLimit = linkedSignal({
    source: this.strategy.impact,
    computation: () => 20,
  });

  constructor() {
    const map = inject(MapViewport);
    afterNextRender({
      read: () => {
        if (map.ready()) map.measureLayout(false);
      },
    });
  }

  protected gdp(value: number): string {
    return formatHeaderGdp({ value, unit: 'MIO EUR', partial: false }, this.i18n.language())
      .display;
  }

  protected countLabel(key: StrategyMessage, count: number): string {
    return this.text(key).replace('{n}', this.i18n.number(count, { maximumFractionDigits: 0 }));
  }

  protected placeCountLabel(
    key: 'strategyCutCount' | 'strategyNoticeableCount',
    count: number,
  ): string {
    const countText = this.countLabel(
      count === 1 ? 'strategyOnePlace' : 'strategyPlaceCount',
      count,
    );
    return this.text(key).replace('{n}', countText);
  }

  protected reopen(): void {
    void this.strategy.setClosure(this.state.release()!, null);
  }
}
