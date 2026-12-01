import { AdvisorStatements } from '../advisors/advisor-statements';
import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  TemplateRef,
  ViewEncapsulation,
  afterNextRender,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  output,
  model,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import type { ExplorerUnit } from '../core/release/explorer-data';
import { ReleaseError } from '../core/release/release-error';
import type { Release } from '../core/release/release';
import { PhoneCityLens } from '../map/phone-city-lens';
import { StrategyRoadNote } from '../strategy/strategy-road-note';
import { CityComparisons } from './city-comparisons';
import { CityDemographics } from './city-demographics';
import { CityLandscape } from './city-landscape';
import { CityProfile } from './city-profile';
import { CITY_TABS, type CityTab } from './city-tabs';
import type { StructureRow } from './city-structure';

@Component({
  selector: 'app-city-panel',
  imports: [
    NgTemplateOutlet,
    AdvisorStatements,
    CityDemographics,
    CityLandscape,
    PhoneCityLens,
    StrategyRoadNote,
  ],
  templateUrl: './city-panel.html',
  styleUrls: ['./city-panel.scss', './city-map-controls.scss', './city-observations.scss'],
  encapsulation: ViewEncapsulation.None,
})
export class CityPanel {
  readonly release = input.required<Release>();
  readonly cityId = input.required<string>();
  readonly activeTab = model<CityTab>('overview');
  readonly selectedTile = input<number | null>(null);
  readonly mapControls = input<TemplateRef<unknown> | null>(null);
  readonly resolved = output<ExplorerUnit>();
  readonly closed = output<void>();
  readonly inspect = output<void>();
  readonly focusTile = output<number>();
  readonly showOnMap = output<void>();
  readonly source = output<{ event: Event; id: string }>();

  protected readonly i18n = inject(I18n);
  private readonly destroy = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly body = viewChild<ElementRef<HTMLElement>>('cityBody');
  private readonly mapToggle = viewChild<ElementRef<HTMLButtonElement>>('mapToggle');
  protected readonly mapControlsOpen = signal(false);

  protected readonly profile = new CityProfile(this.release, this.cityId, this.i18n, this.destroy);
  protected readonly jungholz = computed(() =>
    /^AT:gem:\d{4}:70818$/.test(this.profile.city()?.id ?? ''),
  );
  protected readonly unreported = ({ status }: StructureRow) => status === 'not_reported';
  protected readonly comparisons = new CityComparisons(this.profile);
  protected readonly tabs = computed(() =>
    CITY_TABS.filter((tab) => {
      if (tab === 'advisors') return this.profile.city()?.iso === 'AT';
      if (tab === 'heritage') return this.profile.hasHeritage();
      if (tab === 'people' || tab === 'work') return this.profile.available(tab);
      return true;
    }),
  );
  protected readonly tab = computed(() => {
    const wanted = this.activeTab();
    return this.tabs().includes(wanted) ? wanted : 'overview';
  });

  constructor() {
    effect(() => {
      const release = this.release();
      untracked(() => void this.profile.load(release));
    });
    effect(() => {
      const release = this.release();
      const tab = this.tab();
      if (!this.profile.loading()) untracked(() => void this.profile.loadTab(tab, release));
    });
    effect(() => {
      if (this.tab() === 'overview') void this.profile.loadPopulationTrend(this.release());
    });
    effect(() => {
      const city = this.profile.city();
      if (city) this.resolved.emit(city);
    });
    effect(() => {
      if (this.profile.city() && this.activeTab() !== this.tab()) this.activeTab.set(this.tab());
    });
    afterRenderEffect(() => {
      const active = this.host.nativeElement.querySelector<HTMLElement>(`#city-tab-${this.tab()}`);
      active?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const body = this.body()?.nativeElement;
      if (body) body.scrollTop = 0;
    });
  }
  protected errorText(error: unknown): string {
    const message = this.i18n.text(
      error instanceof ReleaseError && error.code === 'fetch' ? 'fetchError' : 'invalidError',
    );
    return error instanceof ReleaseError ? `${message} · ${error.detail}` : message;
  }

  protected coverage(coverage: { reported: number; total: number }): string {
    return this.i18n
      .text('cityIsoCoverage')
      .replace('{reported}', this.i18n.number(coverage.reported))
      .replace('{total}', this.i18n.number(coverage.total));
  }

  protected repeatsCityStateDistrict(
    { name, states }: { name: string; states: readonly { name: string }[] },
    district: string,
  ): boolean {
    return (
      states.some((state) => state.name === name) &&
      this.districtName(district) === name + ' (Stadt)'
    );
  }

  protected districtName(name: string): string {
    return name.replace(/(\S)\(/gu, '$1 (');
  }

  protected closeMapControls(event: Event): void {
    if (!this.mapControlsOpen()) return;
    event.stopPropagation();
    this.mapControlsOpen.set(false);
    this.mapToggle()?.nativeElement.focus();
  }

  protected tabLabel(tab: CityTab): string {
    switch (tab) {
      case 'people':
        return this.i18n.text('populationSettlement');
      case 'work':
        return this.i18n.text('economyWork');
      case 'environment':
        return this.i18n.text('climateProtectedAreas');
      case 'heritage':
        return this.i18n.text('heritageTourism');
      default:
        return this.i18n.text(`cityTab_${tab}`);
    }
  }

  /** Arrow keys, Home and End move between tabs (automatic activation). */
  protected tabKey(event: KeyboardEvent): void {
    const tabs = this.tabs();
    const index = tabs.indexOf(this.tab());
    const next =
      event.key === 'ArrowRight'
        ? (index + 1) % tabs.length
        : event.key === 'ArrowLeft'
          ? (index - 1 + tabs.length) % tabs.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? tabs.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    this.activeTab.set(tabs[next]);
    queueMicrotask(() =>
      this.host.nativeElement
        .querySelector<HTMLElement>(`#city-tab-${tabs[next]}`)
        ?.focus({ preventScroll: true }),
    );
  }

  /** Opens the Sources tab at a dataset used by the selected indicator. */
  protected showSources(columns: readonly string[]): void {
    const sources = new Set(columns.flatMap((id) => this.profile.byId().get(id)?.sources ?? []));
    const dataset = this.profile
      .sourceGroups()
      .flatMap(({ datasets }) => datasets)
      .find(({ credit }) => sources.has(credit.source));
    this.activeTab.set('sources');
    afterNextRender(
      () => {
        const body = this.body()?.nativeElement;
        const target = dataset
          ? body?.querySelector<HTMLElement>(`[data-source="${CSS.escape(dataset.credit.source)}"]`)
          : body;
        target?.scrollIntoView({ block: 'nearest' });
        target?.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }
}
