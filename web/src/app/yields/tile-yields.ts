import {
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
} from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import { ReleaseError } from '../core/release/release-error';
import { ReleaseState } from '../core/release/release-state';
import type { MetricData } from '../core/release/release';
import type { YieldTrace } from '../core/release/yield-trace';
import { formatPeriod } from '../core/release/vintage';
import { statusText } from '../core/tile-format';
import { DisclosureChevron } from '../disclosure-chevron';
import { MapScene } from '../map/map-scene';
import { explainYield } from './yield-explain';
import { YieldIcon } from './yield-icon';
import { MAX_PIPS, releaseYields, yieldMetricId, type YieldName } from './yields';

interface Loaded<T> {
  data?: T;
  error?: string;
}

/**
 * The tile inspector's "Yields" section: per yield the pips (quick facts) and, behind ⓘ, the rule in
 * words with its inputs, thresholds and lineage. Pip columns supply the collapsed preview when a
 * tile is selected. Each yield's trace still loads when its explanation opens.
 */
@Component({
  selector: 'app-tile-yields',
  imports: [DisclosureChevron, YieldIcon],
  templateUrl: './tile-yields.html',
  styleUrl: './tile-yields.scss',
})
export class TileYields {
  readonly index = input.required<number>();
  readonly sources = output<{ event: Event; id: string }>();
  protected readonly i18n = inject(I18n);
  protected readonly state = inject(ReleaseState);
  private readonly scene = inject(MapScene);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly names = computed(() => releaseYields(this.state.release()));
  /** Open from the start while a yield lens is on the map; otherwise on demand. */
  protected readonly active = computed(() => this.scene.activeYield() !== null);
  protected readonly openOverride = signal<boolean | undefined>(undefined);
  protected readonly sectionOpen = computed(() => this.openOverride() ?? this.active());
  protected readonly columns = signal<Partial<Record<YieldName, Loaded<MetricData>>>>({});
  protected readonly traces = signal<Partial<Record<YieldName, Loaded<YieldTrace>>>>({});
  protected readonly expanded = linkedSignal<number, YieldName | null>({
    source: this.index,
    computation: () => null,
  });
  protected readonly formatPeriod = formatPeriod;

  protected readonly rows = computed(() => {
    const release = this.state.release();
    const tile = this.index();
    const columns = this.columns();
    const traces = this.traces();
    return this.names().map((name) => {
      const metric = release!.metricsById.get(yieldMetricId(name))!;
      const column = columns[name];
      const value = column?.data?.values[tile];
      // The publisher lists the pip counts (0 through the threshold count) as scale breaks.
      const breaks = metric.scale.type === 'linear' ? metric.scale.breaks : undefined;
      const catalogueMax =
        breaks &&
        breaks.length > 1 &&
        breaks.length <= MAX_PIPS + 1 &&
        breaks.every((pip, index) => pip === index)
          ? breaks.length - 1
          : undefined;
      const max = traces[name]?.data?.thresholds.length ?? catalogueMax;
      return {
        name,
        metric,
        label: this.i18n.label(metric.label),
        loading: !column || (!column.data && !column.error),
        error: column?.error,
        pips: typeof value === 'number' ? value : null,
        max,
        slots: Array.from(
          { length: max ?? (typeof value === 'number' ? value : 0) },
          (_, index) => index,
        ),
        status: column?.data?.status?.[tile],
      };
    });
  });

  /** Sum over the six yields, when every pip column has a score here. */
  protected readonly total = computed(() => {
    const rows = this.rows();
    if (!rows.length || rows.some(({ pips }) => pips === null)) return null;
    return rows.reduce((sum, { pips }) => sum + pips!, 0);
  });
  protected readonly previewLabel = computed(() =>
    this.rows()
      .map(({ label, pips }) => `${label} ${this.i18n.number(pips ?? 0)}`)
      .join(', '),
  );

  protected readonly explanation = computed(() => {
    const name = this.expanded();
    const release = this.state.release();
    if (!name || !release) return null;
    const trace = this.traces()[name]?.data;
    const row = this.rows().find((candidate) => candidate.name === name);
    if (!trace || !row || row.loading) return null;
    return explainYield(
      name,
      trace,
      this.index(),
      { value: row.pips, status: row.status },
      {
        language: this.i18n.language(),
        yieldLabel: row.metric.label,
        inputLabel: (id) => release.metricsById.get(id)?.label,
      },
    );
  });

  constructor() {
    effect(() => {
      const names = this.names();
      untracked(() => {
        for (const name of names) {
          if (!this.columns()[name]) void this.loadColumn(name);
        }
      });
    });
  }

  protected toggled(open: boolean): void {
    if (open !== this.sectionOpen()) this.openOverride.set(open);
  }

  protected async loadColumn(name: YieldName): Promise<void> {
    const release = this.state.release();
    if (!release) return;
    this.columns.update((columns) => ({ ...columns, [name]: {} }));
    try {
      const data = await release.metric(yieldMetricId(name));
      if (!this.destroyRef.destroyed)
        this.columns.update((columns) => ({ ...columns, [name]: { data } }));
    } catch (error) {
      if (this.destroyRef.destroyed) return;
      const detail =
        error instanceof ReleaseError ? error.detail : `tiles/${yieldMetricId(name)}.json`;
      this.columns.update((columns) => ({ ...columns, [name]: { error: detail } }));
    }
  }

  protected toggleExplanation(name: YieldName): void {
    const open = this.expanded() === name ? null : name;
    this.expanded.set(open);
    if (open && !this.traces()[open]?.data) void this.loadTrace(open);
  }

  protected async loadTrace(name: YieldName): Promise<void> {
    const release = this.state.release();
    if (!release?.yieldTrace) {
      this.traces.update((traces) => ({ ...traces, [name]: { error: `yields/${name}.json` } }));
      return;
    }
    this.traces.update((traces) => ({ ...traces, [name]: {} }));
    try {
      const data = await release.yieldTrace(yieldMetricId(name));
      if (!this.destroyRef.destroyed)
        this.traces.update((traces) => ({ ...traces, [name]: { data } }));
    } catch (error) {
      if (this.destroyRef.destroyed) return;
      const detail = error instanceof ReleaseError ? error.detail : `yields/${name}.json`;
      this.traces.update((traces) => ({ ...traces, [name]: { error: detail } }));
    }
  }

  protected pipsLabel(pips: number, max: number | undefined): string {
    return this.i18n
      .text(max === undefined ? 'yieldEarnedPips' : 'yieldPips')
      .replace('{n}', String(pips))
      .replace('{max}', String(max));
  }

  protected totalLabel(total: number): string {
    return this.i18n.text('yieldTotalPips').replace('{n}', this.i18n.number(total));
  }

  protected statusText(status?: string): string {
    return statusText(this.i18n, status);
  }
}
