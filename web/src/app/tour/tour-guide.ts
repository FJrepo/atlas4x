import { tourText, type TourMessage } from './tour-text';
import {
  Component,
  ElementRef,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import { formatValue } from '../core/format';
import { ReleaseState } from '../core/release/release-state';
import { MapScene } from '../map/map-scene';
import { RiesenradEggState } from '../eggs/riesenrad-egg-state';
import { type FirstTour, type Decision, type Stop } from './first-tour';
import { AtlasSourceStatus } from '../atlas-source-status';
import type { SourceStatus } from '../map/atlas-startup';

const titles: TourMessage[] = [
  'tourQuestion',
  'tourPopulation',
  'tourField',
  'tourCity',
  'tourWheel',
  'tourVoice',
];
@Component({
  selector: 'app-tour-guide',
  imports: [AtlasSourceStatus],
  templateUrl: './tour-guide.html',
  styleUrl: './tour-guide.scss',
})
export class TourGuide {
  readonly tour = input.required<FirstTour>();
  readonly sourcesStatus = input<SourceStatus | null>(null);
  protected readonly scene = inject(MapScene);
  protected readonly egg = inject(RiesenradEggState);
  protected readonly i18n = inject(I18n);
  protected text(key: TourMessage) {
    return tourText(key, this.i18n.language());
  }
  private readonly state = inject(ReleaseState);
  private readonly release = this.state.release;
  readonly resumed = output<void>();
  readonly navigate = output<Stop>();
  readonly ended = output<Decision>();
  readonly calculate = output<void>();
  protected readonly stops = [1, 2, 3, 4, 5] as const;
  protected readonly demoStops = [0, ...this.stops] as const;
  protected readonly titles = titles;
  protected readonly expanded = signal(false);
  protected readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly compact = viewChild<ElementRef<HTMLButtonElement>>('compact');
  protected readonly step = computed(() => this.tour().stop() ?? 0);
  protected readonly result = computed(() => typeof this.egg.state() === 'object');
  protected readonly action = computed<TourMessage | null>(() => {
    switch (this.step()) {
      case 0:
        return 'tourShow';
      case 1:
        return !this.scene.pendingLens() && this.scene.activeLens()?.id !== 'population'
          ? 'tourSkip'
          : 'tourCloser';
      case 2:
        return !this.scene.pendingLens() && this.field() === null ? 'tourSkip' : 'tourProfile';
      case 3:
        return this.tour().city() ? 'tourToWheel' : 'tourSkip';
      case 4:
        return !this.tour().wheel() || this.egg.state() === 'unavailable'
          ? 'tourSkip'
          : this.result()
            ? 'tourAdvisors'
            : 'tourCalculate';
      case 5:
        return null;
    }
  });
  protected readonly field = computed(() => {
    const tile = this.tour().tile();
    const column = this.scene.activeValues();
    if (
      tile === undefined ||
      this.scene.activeLens()?.id !== 'population' ||
      column?.status?.[tile]
    )
      return null;
    const value = column?.values[tile];
    const metric = this.release()?.metricsById.get('pop.total');
    return metric && typeof value === 'number'
      ? formatValue(value, metric.unit, metric.method, this.i18n.language()).text +
          ' ' +
          this.i18n.unit(metric.unit)
      : null;
  });
  protected count(step: number): string {
    return this.text('tourProgress').replace('{n}', String(step));
  }
  focus(): void {
    const target = this.heading()?.nativeElement;
    (target?.checkVisibility() ? target : this.compact()?.nativeElement)?.focus({
      preventScroll: true,
    });
  }
  protected primary(): void {
    const step = this.step();
    if (this.action() === 'tourCalculate') this.calculate.emit();
    else this.navigate.emit((step + 1) as Stop);
  }
}
