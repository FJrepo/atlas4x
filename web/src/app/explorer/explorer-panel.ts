import { DOCUMENT } from '@angular/common';
import { CdkVirtualScrollViewport, ScrollingModule } from '@angular/cdk/scrolling';
import { toSignal } from '@angular/core/rxjs-interop';
import {
  Component,
  DestroyRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  model,
  output,
  signal,
  untracked,
  viewChild,
  type ElementRef,
} from '@angular/core';
import { filter, fromEvent, map, startWith, take } from 'rxjs';
import { I18n, type Message } from '../core/i18n/i18n';
import { metricAbbreviations } from '../core/metric-abbreviations';
import { RowMapPin } from '../row-map-pin';
import type {
  ExplorerLevel,
  ExplorerLevelHeader,
  ExplorerTable,
  ExplorerUnit,
} from '../core/release/explorer-data';
import { englishAdminName, searchPlaceName } from '../core/release/places';
import { publishedValue } from '../core/release/explorer-data';
import { ReleaseError } from '../core/release/release-error';
import { ReleaseState } from '../core/release/release-state';
import type { Release } from '../core/release/release';
import { DEFAULT_ANALYSIS, DEFAULT_SCATTER, type ScatterAnalysis } from './explorer-analysis';
import { categoryLabel, ExplorerCell } from './explorer-cell';
import {
  cellFormat,
  chooseColumnSet,
  columnSets,
  type ColumnSet,
  type ColumnSetId,
} from './explorer-columns';
import { ExplorerScatter } from './explorer-scatter';
import {
  ambiguousNames,
  explorerRows,
  explorerScope,
  filterRows,
  visibleRows,
  type ExplorerRow,
} from './explorer-rows';
import { brushedUnits, defaultLogScale, scatterData } from './scatter-data';

type Column = ExplorerTable['columns'][number];
const NAME = 'name';

@Component({
  selector: 'app-explorer-panel',
  imports: [ScrollingModule, ExplorerScatter, ExplorerCell, RowMapPin],
  templateUrl: './explorer-panel.html',
  styleUrls: [
    './explorer-panel.scss',
    './explorer-panel-layout.scss',
    './explorer-panel-phone.scss',
  ],
  host: {
    '[class.sheet-peek]': "sheet() === 'peek'",
    '[class.sheet-full]': "sheet() === 'full'",
  },
})
export class ExplorerPanel implements OnInit {
  protected readonly searchPlaceName = searchPlaceName;
  readonly release = input.required<Release>();
  readonly preferredLevel = input<ExplorerLevel | null>(null);
  readonly activeUnit = input<string | null>(null);
  readonly selectedTile = input<number | null>(null);
  readonly citySelected = input(false);
  readonly analysis = model(DEFAULT_ANALYSIS);
  readonly levelChanged = output<ExplorerLevel>();
  readonly chosen = output<ExplorerUnit>();
  readonly mapChosen = output<ExplorerUnit>();
  readonly restored = output<ExplorerUnit>();
  readonly unitUnavailable = output<void>();
  readonly closed = output<void>();
  readonly resetRequested = output<void>();

  protected readonly i18n = inject(I18n);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly state = inject(ReleaseState, { optional: true });
  private readonly viewport = viewChild(CdkVirtualScrollViewport);
  private readonly nameInput = viewChild<ElementRef<HTMLInputElement>>('nameInput');
  private readonly details = viewChild<ElementRef<HTMLElement>>('details');
  private readonly heading = viewChild<ElementRef<HTMLElement>>('headingScroll');
  private detailScroll?: { left: number; top: number };
  private readonly closeButton = viewChild.required<ElementRef<HTMLButtonElement>>('closeButton');
  private request = 0;

  private readonly phoneMedia = inject(DOCUMENT).defaultView!.matchMedia('(max-width: 640px)');
  protected readonly phone = toSignal(
    fromEvent<MediaQueryListEvent>(this.phoneMedia, 'change').pipe(map((event) => event.matches)),
    { initialValue: this.phoneMedia.matches },
  );
  protected readonly sheet = signal('half');
  protected readonly presentation = signal<'table' | 'plot'>('table');
  /** Dense rows on desktop; touch rows allow wrapped names and a 44 px map action. */
  protected readonly rowHeight = computed(() => (this.phone() ? 46 : 25));
  protected readonly detailText = signal('');
  protected readonly detailSource = signal<EventTarget | null>(null);
  protected readonly levels = signal<ExplorerLevelHeader[]>([]);
  protected readonly level = signal<ExplorerLevel | null>(null);
  protected readonly table = signal<ExplorerTable | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<unknown>(null);
  protected readonly refreshing = signal(false);
  protected readonly columnError = computed(
    () => this.error() ?? this.table()?.columnErrors?.values().next().value,
  );
  protected readonly query = computed(() => this.analysis().query);
  protected readonly parent = computed(() => this.analysis().parent);
  private readonly sortKey = computed(() => this.analysis().sortKey);
  protected readonly descending = computed(() => this.analysis().descending);
  protected readonly scatter = computed(() => this.analysis().scatter);
  protected readonly columns = computed(() => this.table()?.columns ?? []);
  protected readonly sets = computed(() => columnSets(this.columns()));
  protected readonly columnSet = computed(() =>
    chooseColumnSet(this.sets(), this.analysis().columnSet, this.sortKey()),
  );
  protected readonly visibleColumns = computed(
    () => this.sets().find(({ id }) => id === this.columnSet())?.columns ?? [],
  );
  protected readonly hasGdp = computed(() =>
    this.visibleColumns().some(({ id }) => id === 'gdp.total'),
  );
  protected readonly hasEstimates = computed(() =>
    this.visibleColumns().some((column) => this.estimated(column)),
  );
  /** Grid tracks weighted by the header label length (8 to 18 characters) so labels fit on one line. */
  protected readonly tracks = computed(() =>
    this.visibleColumns()
      .map((column) => {
        const weight = Math.min(18, Math.max(8, this.shortLabel(column).length));
        const min = column.id === 'gdp.total' ? 'var(--gdp-min)' : 'var(--metric-min)';
        return `minmax(${min}, ${weight}fr)`;
      })
      .join(' '),
  );
  protected readonly scatterColumns = computed(() =>
    this.columns().filter(({ kind }) => kind !== 'categorical'),
  );
  protected readonly canPlot = computed(
    () => this.level() === 'municipality' && this.scatterColumns().length >= 2,
  );
  private readonly axisX = computed(() => this.scatter()?.axisX);
  private readonly axisY = computed(() => this.scatter()?.axisY);
  private readonly logX = computed(() => this.scatter()?.logX ?? false);
  private readonly logY = computed(() => this.scatter()?.logY ?? false);
  private readonly admins = computed(
    () => new Map(this.release().units.map((unit) => [unit.id, unit])),
  );
  private readonly rows = computed(() => explorerRows(this.table()?.units ?? [], this.admins()));
  protected readonly plotRows = computed(() =>
    filterRows(this.rows(), this.query(), this.parent()),
  );
  protected readonly plot = computed(() => {
    const columns = this.scatterColumns();
    const errors = this.table()?.columnErrors;
    if (columns.length < 2 || errors?.has(this.axisX() ?? '') || errors?.has(this.axisY() ?? ''))
      return null;
    const x = columns.find(({ id }) => id === this.axisX()) ?? columns[0];
    const y =
      columns.find(({ id }) => id === this.axisY()) ?? columns.find(({ id }) => id !== x.id)!;
    return { x, y, data: scatterData(this.plotRows(), x, y, this.logX(), this.logY()) };
  });
  protected readonly brushed = computed(() => {
    const brush = this.scatter()?.brush;
    if (!brush) return null;
    const plot = this.plot();
    return plot ? brushedUnits(plot.data.points, brush) : null;
  });
  private readonly collator = computed(
    () => new Intl.Collator(this.i18n.language(), { sensitivity: 'base', numeric: true }),
  );
  protected readonly formats = computed(() => {
    const language = this.i18n.language();
    return new Map(this.columns().map((column) => [column.id, cellFormat(column, language)]));
  });
  protected readonly terrainLabels = computed(() => {
    const scale = this.release().metricsById.get('terrain.class')?.scale;
    return new Map(
      scale?.type === 'categorical'
        ? scale.categories.map(({ code, label }) => [code, this.i18n.label(label)])
        : [],
    );
  });
  protected readonly parents = computed(() => {
    const ids = new Set(this.rows().flatMap((row) => row.filterParents));
    const options = [...ids]
      .map((id) => this.admins().get(id)!)
      .sort((a, b) => this.collator().compare(a.name, b.name));
    const states = options.filter((unit) => unit.level === 'state');
    const isNeighbour = ({ iso }: { iso: string }) => iso === 'CH' || iso === 'LI';
    return [
      { label: 'explorerStates', options: states.filter((unit) => !isNeighbour(unit)) },
      { label: 'explorerNeighbourRegions', options: states.filter(isNeighbour) },
      { label: 'explorerDistricts', options: options.filter((unit) => unit.level === 'district') },
    ] as const;
  });
  protected readonly displayRows = computed(() =>
    visibleRows(
      this.rows(),
      this.query(),
      this.parent(),
      this.sortValues(),
      this.descending(),
      this.collator(),
      this.brushed(),
    ),
  );
  protected readonly pinned = computed(() => {
    const id = this.activeUnit();
    return this.level() === 'municipality' && id && !this.displayRows().some((row) => row.id === id)
      ? this.rows().find((row) => row.id === id)
      : undefined;
  });
  private readonly duplicateNames = computed(() => ambiguousNames(this.displayRows()));
  private readonly cursor = linkedSignal<number, number>({
    source: () => this.displayRows().length,
    computation: (count, previous) => Math.min(previous?.value ?? 0, Math.max(0, count - 1)),
  });
  private readonly visibleRange = signal(
    { start: 0, end: 0 },
    { equal: (a, b) => a.start === b.start && a.end === b.end },
  );
  protected readonly visibleCursor = computed(() => {
    const { start, end } = this.visibleRange();
    const limit = Math.min(end, this.displayRows().length);
    return start < limit ? Math.max(start, Math.min(this.cursor(), limit - 1)) : null;
  });
  private readonly coverage = computed(() => {
    const full = new Set(
      this.release()
        .manifest.countries.filter(({ role }) => role === 'full')
        .map(({ iso }) => iso),
    );
    return explorerScope(this.rows(), this.admins(), full);
  });
  protected readonly resultScope = computed(() => {
    const parent = this.admins().get(this.parent());
    if (parent) {
      return this.i18n.language() === 'en'
        ? (englishAdminName(parent) ?? parent.name)
        : parent.name;
    }
    if (this.level() === 'municipality') {
      const rows = this.displayRows();
      const admins = this.admins();
      const country = ({ id }: ExplorerRow) => admins.get(id)?.iso ?? id.split(':')[0];
      const domestic = rows.filter((row) => country(row) === 'AT').length;
      const neighbours = rows.filter((row) => ['CH', 'LI'].includes(country(row))).length;
      if (domestic && neighbours && domestic + neighbours === rows.length) {
        return this.i18n
          .text('explorerAustriaNeighbourBreakdown')
          .replace('{domestic}', this.i18n.number(domestic))
          .replace('{neighbours}', this.i18n.number(neighbours));
      }
    }
    const { countries, neighbours } = this.coverage();
    const labels = countries.map((iso) => this.i18n.country(iso));
    if (neighbours) labels.push(this.i18n.text('explorerNeighbourAreas'));
    return labels.join(' + ') || this.i18n.text('explorerReleaseArea');
  });
  protected readonly resultNoun = computed(() => {
    const count = this.brushed() ? this.plotRows().length : this.displayRows().length;
    const level = this.level();
    if (count === 1 && level) return this.i18n.text(`explorerOne_${level}`);
    const label = this.levels().find(({ id }) => id === level)?.label;
    return label ? this.i18n.label(label) : this.i18n.text('explorerResults');
  });
  private readonly sortValues = computed(() => {
    const column = this.columns().find(({ id }) => id === this.sortKey());
    return column?.values.map((_, index) => {
      const value = publishedValue(column, index);
      return typeof value === 'string'
        ? categoryLabel(column.id, value, this.terrainLabels())
        : value;
    });
  });
  private readonly matchesByTile = computed(() => {
    const byTile = new Map<number, Set<string>>();
    for (const row of this.rows()) {
      for (const tile of row.tiles) {
        let matches = byTile.get(tile);
        if (!matches) byTile.set(tile, (matches = new Set()));
        matches.add(row.id);
      }
    }
    return byTile;
  });
  private readonly matched = computed(() => this.matchesByTile().get(this.selectedTile() ?? -1));
  /**
   * The one row that matches the current selection: the chosen unit, or for a selected hex the unit the
   * tile inspector names (the municipality covering most of the hex, or its district).
   */
  protected readonly selectedRow = computed(() => {
    const active = this.activeUnit();
    if (active) return active;
    const matched = this.matched();
    const tile = this.selectedTile();
    if (!matched?.size || tile === null) return null;
    if (matched.size === 1) return [...matched][0];
    if (!this.state) return null;
    if (this.level() === 'district') {
      const district = this.state.tileAdmin(tile)?.district?.id;
      return district && matched.has(district) ? district : null;
    }
    const municipality = this.state.tile(tile).municipalityId;
    return municipality && matched.has(municipality) ? municipality : null;
  });
  protected readonly trackRow = (_: number, row: ExplorerRow) => row.id;

  constructor() {
    afterNextRender(() => this.closeButton().nativeElement.focus({ preventScroll: true }));
    effect(() => {
      const preferred = this.preferredLevel();
      if (
        preferred &&
        this.levels().some(({ id }) => id === preferred) &&
        preferred !== this.level()
      ) {
        untracked(() => void this.loadLevel(preferred));
      }
    });
    effect(() => {
      const scatter = this.scatter() !== null;
      const city = this.citySelected();
      this.presentation.set(scatter && !(this.phone() && city) ? 'plot' : 'table');
    });
    effect((cleanup) => {
      this.rowHeight();
      const viewport = this.viewport();
      if (!viewport) {
        this.visibleRange.set({ start: 0, end: 0 });
        return;
      }
      const element = viewport.elementRef.nativeElement;
      const rendered = viewport.renderedRangeStream.subscribe(() =>
        this.measureVisibleRows(viewport),
      );
      const resize = new ResizeObserver(() => this.measureVisibleRows(viewport));
      resize.observe(element);
      const render = afterNextRender(() => this.measureVisibleRows(viewport), {
        injector: this.injector,
      });
      cleanup(() => {
        rendered.unsubscribe();
        resize.disconnect();
        render.destroy();
      });
    });
    effect((cleanup) => {
      const viewport = this.viewport();
      const selected = this.selectedRow();
      const index = selected ? this.displayRows().findIndex((row) => row.id === selected) : -1;
      if (!viewport || index < 0) return;
      this.cursor.set(index);
      // Wait for CDK to lay out the virtual spacer before scrolling a newly opened level.
      let render: ReturnType<typeof afterNextRender> | undefined;
      const ready = viewport.renderedRangeStream
        .pipe(
          startWith(viewport.getRenderedRange()),
          filter(({ end }) => end > 0),
          take(1),
        )
        .subscribe(() => {
          render = afterNextRender(
            () => {
              if (this.cursor() === index) this.revealRow(index);
            },
            { injector: this.injector },
          );
        });
      cleanup(() => {
        ready.unsubscribe();
        render?.destroy();
      });
    });
  }

  ngOnInit(): void {
    void this.loadCatalog();
  }

  private async loadCatalog(): Promise<void> {
    this.error.set(null);
    this.loading.set(true);
    try {
      const catalog = await this.release().explorer!.catalog();
      if (this.destroyRef.destroyed) return;
      this.levels.set(catalog.levels);
      const id =
        catalog.levels.find((level) => level.id === this.preferredLevel())?.id ??
        catalog.levels[0]?.id;
      if (id) {
        if (id !== this.preferredLevel()) this.levelChanged.emit(id);
        await this.loadLevel(id);
      } else this.loading.set(false);
    } catch (error) {
      if (this.destroyRef.destroyed) return;
      this.error.set(error);
      this.loading.set(false);
    }
  }

  private async loadLevel(id: ExplorerLevel, keepRows = false): Promise<void> {
    const request = ++this.request;
    this.level.set(id);
    this.error.set(null);
    this.refreshing.set(keepRows);
    this.loading.set(!keepRows);
    if (!keepRows) {
      this.table.set(null);
      this.cursor.set(0);
    }
    try {
      const table = await this.release().explorer!.level(id, undefined, true);
      if (request !== this.request || this.destroyRef.destroyed) return;
      this.table.set(table);
      this.validateAnalysis(id);
      if (!keepRows && this.activeUnit()) {
        const unit = table.units.find((row) => row.id === this.activeUnit());
        if (unit) this.restored.emit(unit);
        else this.unitUnavailable.emit();
      }
    } catch (error) {
      if (request === this.request && !this.destroyRef.destroyed) this.error.set(error);
    } finally {
      if (request === this.request && !this.destroyRef.destroyed) {
        this.loading.set(false);
        this.refreshing.set(false);
      }
    }
  }

  private validateAnalysis(level: ExplorerLevel): void {
    const state = this.analysis();
    const parent = this.parents().some(({ options }) =>
      options.some(({ id }) => id === state.parent),
    )
      ? state.parent
      : '';
    const failed = this.table()?.columnErrors;
    const sortKey =
      failed?.has(state.sortKey) || this.columns().some(({ id }) => id === state.sortKey)
        ? state.sortKey
        : NAME;
    let scatter = level === 'municipality' ? state.scatter : null;
    if (scatter) {
      const plot = this.plot();
      if (!plot) {
        if (!failed?.has(scatter.axisX) && !failed?.has(scatter.axisY)) scatter = null;
        else if (parent !== state.parent && scatter.brush) scatter = { ...scatter, brush: null };
      } else if (
        scatter.axisX !== plot.x.id ||
        scatter.axisY !== plot.y.id ||
        parent !== state.parent
      ) {
        scatter = {
          ...scatter,
          axisX: plot.x.id,
          axisY: plot.y.id,
          brush: null,
          logX: scatter.axisX === plot.x.id ? scatter.logX : defaultLogScale(plot.x),
          logY: scatter.axisY === plot.y.id ? scatter.logY : defaultLogScale(plot.y),
        };
      }
    }
    const columnSet = failed?.size
      ? state.columnSet
      : chooseColumnSet(this.sets(), state.columnSet, sortKey);
    if (
      parent !== state.parent ||
      sortKey !== state.sortKey ||
      columnSet !== state.columnSet ||
      scatter !== state.scatter
    ) {
      this.analysis.set({ ...state, parent, sortKey, columnSet, scatter });
    }
  }

  protected changeLevel(id: string): void {
    const level = this.levels().find((item) => item.id === id);
    if (level) this.levelChanged.emit(level.id);
  }

  protected retry(): void {
    const level = this.level();
    if (this.refreshing()) return;
    if (level) void this.loadLevel(level, !!this.table());
    else void this.loadCatalog();
  }

  protected filter(query: string, parent: string): void {
    const state = this.analysis();
    if (query === state.query && parent === state.parent) return;
    const scatter = state.scatter?.brush ? { ...state.scatter, brush: null } : state.scatter;
    this.analysis.set({ ...state, query, parent, scatter });
    this.resetCursor();
  }

  protected clearFilters(): void {
    this.filter('', '');
    if (this.brushed()) this.changeScatter({ brush: null });
    this.nameInput()?.nativeElement.focus();
  }

  protected toggleScatter(): void {
    this.analysis.update((state) => ({
      ...state,
      scatter: state.scatter ? null : DEFAULT_SCATTER,
    }));
    this.validateAnalysis('municipality');
    this.show(this.scatter() ? 'plot' : 'table');
    if (this.sheet() === 'peek') this.resizeSheet('half');
  }

  protected resizeSheet(size: string): void {
    this.sheet.set(size);
    this.refreshTable();
  }

  protected plotSettings(open: boolean): void {
    if (open && this.phone() && this.sheet() === 'half') this.resizeSheet('full');
  }

  protected show(presentation: 'table' | 'plot'): void {
    this.presentation.set(presentation);
    if (presentation === 'table' && this.phone()) this.refreshTable();
  }

  private refreshTable(): void {
    afterNextRender(
      () => {
        this.viewport()?.checkViewportSize();
        const index = this.displayRows().findIndex(({ id }) => id === this.activeUnit());
        if (index >= 0) this.revealRow(index);
      },
      { injector: this.injector },
    );
  }

  protected changeScatter(change: Partial<ScatterAnalysis>): void {
    if (change.axisX)
      change.logX = defaultLogScale(this.scatterColumns().find(({ id }) => id === change.axisX));
    if (change.axisY)
      change.logY = defaultLogScale(this.scatterColumns().find(({ id }) => id === change.axisY));
    const resetBrush = 'logX' in change || 'logY' in change;
    this.analysis.update((state) =>
      state.scatter
        ? {
            ...state,
            scatter: { ...state.scatter, ...(resetBrush ? { brush: null } : {}), ...change },
          }
        : state,
    );
    this.resetCursor();
  }

  protected chooseSet(id: ColumnSetId): void {
    const set = this.sets().find((item) => item.id === id);
    if (!set || id === this.columnSet()) return;
    const key = this.sortKey();
    // Sorting by a column the set hides would order the rows invisibly: fall back to the name.
    const hiddenSort = key !== NAME && !set.columns.some((column) => column.id === key);
    this.analysis.update((state) => ({
      ...state,
      columnSet: id,
      sortKey: hiddenSort ? NAME : key,
      descending: !hiddenSort && state.descending,
    }));
    if (hiddenSort) this.resetCursor();
  }

  protected setLabel(id: ColumnSetId): string {
    return this.i18n.text(id === 'overview' || id === 'all' ? `explorerSet_${id}` : id);
  }

  protected setDescription(set: ColumnSet): string | null {
    if (set.id === 'overview') return this.i18n.text('explorerSetOverviewHint');
    if (set.id === 'all')
      return this.i18n.text('explorerSetAllHint').replace('{count}', String(set.columns.length));
    return null;
  }

  protected shortLabel(column: Column): string {
    if (column.id === 'gdp.total' && this.estimated(column))
      return this.i18n.text('explorerEstimatedGdp');
    return this.i18n.text(`explorerShort_${column.id}` as Message) ?? this.i18n.label(column.label);
  }

  protected estimated(column: Column): boolean {
    return column.method === 'modelled';
  }

  protected headerMarker(column: Column): string {
    const label = this.shortLabel(column);
    return this.estimated(column) && !/^(geschätzt|estimated)/iu.test(label) ? '≈' : 'ⓘ';
  }

  protected columnDetails(column: Column): string {
    const label = this.i18n.label(column.label);
    const unit = this.i18n.unit(column.unit);
    const method = this.estimated(column) ? this.columnMethod(column) : '';
    const abbreviations = metricAbbreviations(
      label + ' ' + this.shortLabel(column) + ' ' + method,
      this.i18n.language(),
    );
    return [label, unit, this.i18n.method(column.method), method, ...abbreviations]
      .filter(Boolean)
      .join(' · ');
  }

  private columnMethod(column: Column): string {
    switch (column.id) {
      case 'gdp.total':
        if (column.sources.includes('eurostat-gdp-nuts3')) {
          return this.i18n.text(
            column.sources.includes('statat-aest-municipal')
              ? 'explorerGdpWorkplaceMethod'
              : 'explorerGdpMethod',
          );
        }
        break;
      case 'pop.density':
        return this.i18n.text('explorerPopulationDensityMethod');
      case 'workplace.density':
        return this.i18n.text('explorerWorkplaceDensityMethod');
      case 'education.secondary':
      case 'education.tertiary':
        return this.i18n.text('explorerEducationMethod');
      case 'unemployment.aest':
        return this.i18n.text('explorerUnemploymentMethod');
    }
    if (column.unit === 'nights/resident') return this.i18n.text('explorerNightsMethod');
    return this.i18n.text(`explorerMethod_${column.aggregation}`);
  }

  protected placeQualifier(row: ExplorerRow): string {
    if (!this.duplicateNames().has(row.name)) return '';
    const parents = row.filterParents.map((id) => this.admins().get(id)!);
    const unit =
      parents.find(({ level }) => level === 'district') ??
      parents.find(({ level }) => level === 'state');
    if (!unit) return this.i18n.country(this.admins().get(row.id)?.iso ?? row.id.split(':')[0]);
    return this.i18n.language() === 'en' ? (englishAdminName(unit) ?? unit.name) : unit.name;
  }

  protected sort(key: string): void {
    this.analysis.update((state) => ({
      ...state,
      sortKey: key,
      descending: key === state.sortKey && !state.descending,
    }));
    this.resetCursor();
  }

  private resetCursor(): void {
    this.cursor.set(0);
    this.viewport()?.scrollToIndex(0);
  }

  protected ariaSort(key: string): 'ascending' | 'descending' | null {
    if (key !== this.sortKey()) return null;
    return this.descending() ? 'descending' : 'ascending';
  }

  protected choose(row: ExplorerRow, index: number): void {
    this.cursor.set(index);
    this.chosen.emit(row);
  }

  protected keys(event: KeyboardEvent): void {
    const length = this.displayRows().length;
    const cursor = this.visibleCursor();
    if (
      !length ||
      event.currentTarget !== event.target ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey
    )
      return;
    let index = cursor ?? this.cursor();
    const page = Math.max(
      1,
      Math.floor((this.viewport()?.getViewportSize() ?? 0) / this.rowHeight()),
    );
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowRight':
        this.viewport()?.elementRef.nativeElement.scrollBy(
          event.key === 'ArrowLeft' ? -120 : 120,
          0,
        );
        event.preventDefault();
        return;
      case 'ArrowUp':
        index--;
        break;
      case 'ArrowDown':
        index++;
        break;
      case 'PageUp':
        index -= page;
        break;
      case 'PageDown':
        index += page;
        break;
      case 'Home':
        index = 0;
        break;
      case 'End':
        index = length - 1;
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (cursor !== null && this.canActivate(cursor)) {
          this.choose(this.displayRows()[cursor], cursor);
        }
        return;
      default:
        return;
    }
    event.preventDefault();
    index = Math.min(length - 1, Math.max(0, index));
    this.cursor.set(index);
    this.revealRow(index);
  }

  private revealRow(index: number): void {
    const viewport = this.viewport();
    if (!viewport) return;
    const top = viewport.measureScrollOffset();
    const bottom = top + viewport.getViewportSize();
    const height = this.rowHeight();
    if (index * height < top) viewport.scrollToIndex(index);
    else if ((index + 1) * height > bottom)
      viewport.scrollToOffset((index + 1) * height - (bottom - top));
  }

  private measureVisibleRows(viewport: CdkVirtualScrollViewport): void {
    const { start, end } = viewport.getRenderedRange();
    const element = viewport.elementRef.nativeElement;
    if (!element.clientHeight) {
      this.visibleRange.set({ start: 0, end: 0 });
      return;
    }
    const top = element.scrollTop;
    const bottom = top + element.clientHeight;
    const height = this.rowHeight();
    const firstFull = Math.ceil(top / height);
    const endFull = Math.floor(bottom / height);
    const fullRows = firstFull < endFull;
    this.visibleRange.set({
      start: Math.max(start, fullRows ? firstFull : Math.floor(top / height)),
      end: Math.min(end, fullRows ? endFull : Math.ceil(bottom / height)),
    });
  }

  private canActivate(index: number): boolean {
    const element = this.viewport()?.elementRef.nativeElement;
    const row = element?.querySelector<HTMLElement>(`#explorer-row-${index}.cursor`);
    if (!element || row?.dataset['unit'] !== this.displayRows()[index].id) return false;
    const bounds = row.getBoundingClientRect();
    const top = element.getBoundingClientRect().top + element.clientTop;
    return bounds.bottom > top && bounds.top < top + element.clientHeight;
  }

  protected syncScroll(source: HTMLElement, target: HTMLElement): void {
    if (target.scrollLeft !== source.scrollLeft) target.scrollLeft = source.scrollLeft;
    const viewport = this.viewport();
    if (!viewport) return;
    const scroll = viewport.elementRef.nativeElement;
    if (scroll === source) this.measureVisibleRows(viewport);
    const origin = this.detailScroll;
    if (origin && (scroll.scrollLeft !== origin.left || scroll.scrollTop !== origin.top)) {
      const popover = this.details()?.nativeElement;
      if (popover?.matches(':popover-open')) popover.hidePopover();
    }
  }

  protected showDetails(event: MouseEvent, text: string): void {
    event.stopPropagation();
    const popover = this.details()?.nativeElement;
    const source = event.currentTarget as HTMLButtonElement;
    if (!popover) return;
    if (popover.matches(':popover-open')) {
      const sameSource = this.detailSource() === source;
      popover.hidePopover();
      if (sameSource) return;
    }
    const scroll = this.viewport()?.elementRef.nativeElement;
    const heading = this.heading()?.nativeElement;
    if (scroll) {
      // Focusing an off-screen header can scroll it just before activation. Apply that
      // position now so its queued scroll event does not dismiss the new disclosure.
      if (heading?.contains(source)) this.syncScroll(heading, scroll);
      this.detailScroll = { left: scroll.scrollLeft, top: scroll.scrollTop };
    }
    this.detailText.set(text);
    this.detailSource.set(source);
    popover.showPopover({ source });
  }

  protected detailsClosed(): void {
    if (!this.details()?.nativeElement.matches(':popover-open')) {
      this.detailScroll = undefined;
      this.detailSource.set(null);
    }
  }

  protected errorText(error: unknown): string {
    const message = this.i18n.text(
      error instanceof ReleaseError && error.code === 'fetch' ? 'fetchError' : 'invalidError',
    );
    return error instanceof ReleaseError ? `${message} · ${error.detail}` : message;
  }
}
