import { NgTemplateOutlet } from '@angular/common';
import { CdkVirtualScrollViewport, ScrollingModule } from '@angular/cdk/scrolling';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter, take } from 'rxjs';
import {
  Component,
  DestroyRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
  type ElementRef,
} from '@angular/core';
import { percent, populationCount } from '../core/format';
import { center } from '../core/grid/grid';
import { I18n } from '../core/i18n/i18n';
import type { ExplorerUnit, PopulationTrend } from '../core/release/explorer-data';
import { searchPlaceName } from '../core/release/places';
import type { Release } from '../core/release/release';
import { RowMapPin } from '../row-map-pin';
import { MapViewport } from '../map/map-viewport';
import { RecordLocator } from '../wonders/record-locator';
import { austriaLocator } from '../wonders/wonder-geography';
import {
  cityRecords,
  RECORD_ELEVATION,
  RECORD_MEDIAN_AGE,
  type CityRecord,
} from './cities-index-records';
import {
  CITY_FILTERS,
  POPULATION,
  filterMunicipalities,
  municipalities,
  municipalityTable,
  qualifyingCities,
  type CityFilter,
  type Municipality,
  type MunicipalityColumn,
} from './municipalities';

export interface CitiesSelection {
  unit: ExplorerUnit;
  target: 'city' | 'map';
}

@Component({
  selector: 'app-cities-index',
  imports: [NgTemplateOutlet, RowMapPin, ScrollingModule, RecordLocator],
  templateUrl: './cities-index.html',
  styleUrls: ['./cities-index.scss', './cities-index-directory.scss'],
})
export class CitiesIndex implements OnInit {
  readonly release = input.required<Release>();
  readonly closed = output<CitiesSelection | undefined>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly search = viewChild.required<ElementRef<HTMLInputElement>>('search');
  private readonly viewport = viewChild(CdkVirtualScrollViewport);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private chosen?: CitiesSelection;
  protected readonly i18n = inject(I18n);
  protected readonly loading = signal(true);
  protected readonly error = signal(false);
  protected readonly query = signal('');
  protected readonly map = inject(MapViewport);
  protected readonly virtualize = computed(() => this.filtered().length > 12);
  protected readonly rowHeight = computed(() => (this.map.phoneControls() ? 72 : 54));
  protected readonly recordIndex = signal(0);
  protected readonly moreResults = signal(true);
  protected readonly trackRow = (_: number, city: { row: Municipality }) => city.row.id;
  protected readonly filter = signal<CityFilter | 'districtLeaders'>('cities');
  private readonly data = signal<{
    rows: Municipality[];
    population?: MunicipalityColumn;
    elevation?: MunicipalityColumn;
    medianAge?: MunicipalityColumn;
    trend?: PopulationTrend | null;
  }>({
    rows: [],
  });
  protected readonly searchScope = computed(() =>
    this.i18n.text('citySearchScope').replace('{count}', this.i18n.number(this.data().rows.length)),
  );
  protected readonly hasStatus = computed(() => this.data().rows.some(({ status }) => !!status));
  protected readonly filters = computed(() =>
    this.hasStatus() ? CITY_FILTERS : (['districtLeaders', 'population', 'all'] as const),
  );
  protected readonly searching = computed(() => !!this.query().trim());
  protected readonly searchPlaceName = searchPlaceName;
  protected readonly shownFilter = computed(() => (this.searching() ? 'all' : this.filter()));
  protected readonly filtered = computed(() => {
    const { rows, population } = this.data();
    const filter = this.shownFilter();
    return filter === 'districtLeaders'
      ? qualifyingCities(rows, population)
      : filterMunicipalities(rows, filter, population, this.query());
  });
  protected readonly resultCount = computed(() => {
    const count = this.filtered().length;
    if (count === 1) return `${this.i18n.number(count)} ${this.i18n.text('cityBrowseOne')}`;
    const key = this.searching()
      ? 'cityBrowse-results'
      : (`cityBrowse-${this.shownFilter()}` as const);
    return this.i18n.text(key).replace('{count}', this.i18n.number(count));
  });
  protected readonly records = computed(() => {
    if (this.searching()) return [];
    const { elevation, medianAge, trend } = this.data();
    return cityRecords(this.filtered(), elevation, medianAge, trend);
  });
  protected readonly locator = computed(() => austriaLocator(this.release().tiles));

  protected recordLabel(kind: CityRecord['kind']): string {
    const generic =
      this.filter() !== 'cities' &&
      (kind === 'Largest' || kind === 'Highest' || kind === 'Youngest');
    return this.i18n.text(generic ? `cityRecordMunicipality${kind}` : `cityRecord${kind}`);
  }

  protected recordValue(record: CityRecord): string {
    if (record.kind === 'Growth') return percent(record.value, this.i18n.language(), 1);
    if (record.kind === 'Largest' || record.kind === 'Smallest')
      return this.displayPopulation(record.value);
    return this.i18n.number(record.value, {
      maximumFractionDigits: record.kind === 'Highest' ? 0 : 1,
    });
  }

  protected recordUnit(kind: CityRecord['kind']): string {
    if (kind === 'Growth') return '';
    if (kind === 'Highest') return 'm';
    if (kind === 'Youngest') return this.i18n.text('cityRecordYears');
    return this.i18n.text('cityRecordResidents');
  }

  protected recordNote(kind: CityRecord['kind']): string {
    if (kind === 'Growth') return this.i18n.text('cityRecordGrowthNote');
    if (kind === 'Highest') return this.i18n.text('cityRecordElevationNote');
    if (kind === 'Youngest') return this.i18n.text('cityRecordAgeNote');
    return '';
  }

  protected recordPoint(row: Municipality) {
    if (row.iso !== 'AT' || row.labelTile == null) return null;
    const { q, r } = this.release().tiles;
    return center(q[row.labelTile], r[row.labelTile]);
  }

  protected placeLine(row: Municipality): string {
    if (row.states.length) return row.states.map(({ name }) => name).join(' · ');
    return row.iso ? this.i18n.country(row.iso) : '';
  }

  protected displayPopulation(value: number): string {
    return populationCount(value, this.i18n.language());
  }

  constructor() {
    afterNextRender(() => {
      this.dialog().nativeElement.showModal();
      this.search().nativeElement.focus();
    });
  }

  ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(false);
    try {
      const release = this.release();
      const [table, trend] = await Promise.all([
        municipalityTable(release, [POPULATION, RECORD_ELEVATION, RECORD_MEDIAN_AGE], true),
        release.explorer?.populationTrend?.().catch(() => null),
      ]);
      if ('columnErrors' in table && table.columnErrors?.has(POPULATION))
        throw table.columnErrors.get(POPULATION);
      if (this.destroy.destroyed) return;
      const rows = municipalities(table, release.units);
      this.filter.set(rows.some(({ status }) => !!status) ? 'cities' : 'districtLeaders');
      this.data.set({
        rows,
        population: table.columns.find(({ id }) => id === POPULATION),
        elevation: table.columns.find(({ id }) => id === RECORD_ELEVATION),
        medianAge: table.columns.find(({ id }) => id === RECORD_MEDIAN_AGE),
        trend,
      });
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected updateRecordIndex(strip: HTMLElement): void {
    const first = strip.firstElementChild as HTMLElement | null;
    if (!first) return;
    const cards = Array.from(strip.children) as HTMLElement[];
    const offset = strip.scrollLeft + first.offsetLeft;
    this.recordIndex.set(
      cards.reduce(
        (nearest, card, index) =>
          Math.abs(card.offsetLeft - offset) < Math.abs(cards[nearest].offsetLeft - offset)
            ? index
            : nearest,
        0,
      ),
    );
  }

  protected readListPosition(viewport: CdkVirtualScrollViewport): void {
    this.moreResults.set(viewport.measureScrollOffset('bottom') > 2);
  }

  protected searchFor(query: string): void {
    this.query.set(query);
    this.recordIndex.set(0);
    this.moreResults.set(true);
    this.viewport()?.scrollToIndex(0);
  }

  protected resetFilters(): void {
    this.search().nativeElement.value = '';
    this.searchFor('');
    this.browse('all');
    this.search().nativeElement.focus();
  }

  protected browse(filter: CityFilter | 'districtLeaders'): void {
    this.filter.set(filter);
    this.recordIndex.set(0);
    this.dialog().nativeElement.querySelector('.records')?.scrollTo({ left: 0 });
    this.moreResults.set(true);
    this.viewport()?.scrollToIndex(0);
  }

  protected wrapToLastResult(event: Event): void {
    const viewport = this.viewport();
    const last = this.filtered().length - 1;
    if (!viewport || viewport.getRenderedRange().end > last) return;
    event.preventDefault();
    this.focusVirtualRow(viewport, last, '.row-pin');
  }

  /** Continue native Tab order when the next focusable row is outside the rendered slice. */
  protected continueTab(event: KeyboardEvent, viewport: CdkVirtualScrollViewport): void {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
    const button = event.target as HTMLElement;
    const row = button.closest<HTMLElement>('[data-city-index]');
    if (!row || button.matches('.city-row') !== event.shiftKey) return;
    const next = Number(row.dataset['cityIndex']) + (event.shiftKey ? -1 : 1);
    const range = viewport.getRenderedRange();
    if (next < 0 || next >= this.filtered().length || (next >= range.start && next < range.end))
      return;

    event.preventDefault();
    this.focusVirtualRow(viewport, next, event.shiftKey ? '.row-pin' : '.city-row');
  }

  private focusVirtualRow(
    viewport: CdkVirtualScrollViewport,
    next: number,
    selector: string,
  ): void {
    viewport.renderedRangeStream
      .pipe(
        filter(({ start, end }) => start <= next && next < end),
        take(1),
        takeUntilDestroyed(this.destroy),
      )
      .subscribe(() =>
        afterNextRender(
          () =>
            viewport.elementRef.nativeElement
              .querySelector<HTMLButtonElement>(`[data-city-index="${next}"] ${selector}`)
              ?.focus(),
          { injector: this.injector },
        ),
      );
    viewport.scrollToIndex(next);
  }

  protected choose(unit: ExplorerUnit, target: CitiesSelection['target']): void {
    this.chosen = { unit, target };
    this.dialog().nativeElement.close();
  }

  protected onClose(): void {
    this.closed.emit(this.chosen);
  }
}
