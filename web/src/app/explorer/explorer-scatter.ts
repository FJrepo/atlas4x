import {
  Component,
  DestroyRef,
  Directive,
  ElementRef,
  Input,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ScatterChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { init, use, type EChartsType } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { explorerNumberFormat } from '../core/format';
import { I18n } from '../core/i18n/i18n';
import { Theme } from '../core/theme';
import { numericValue, publishedValue, type ExplorerTable } from '../core/release/explorer-data';
import type { Lens, MetricValue } from '../core/release/release';
import { ReleaseState } from '../core/release/release-state';
import { lensStyle } from '../map/lens-style';
import { MapScene } from '../map/map-scene';
import { yieldLensStyle } from '../yields/yield-style';
import { yieldNameOf } from '../yields/yields';
import type { ExplorerRow } from './explorer-rows';
import type { ScatterAnalysis } from './explorer-analysis';
import { cellFormat, columnDigits } from './explorer-columns';
import {
  clampPlotPoint,
  editRangeBound,
  formatRangeBound,
  orderedRange,
  outwardRangeBound,
  parseRangeBound,
  type RangeEdit,
} from './range-input';
import {
  categoryColourScale,
  metricColourScale,
  stateColour,
  statusColour,
  STATUS_ORDER,
  type PlotColour,
} from './scatter-colour';
import {
  austriaMedian,
  brushedUnits,
  labelCandidates,
  logAxisMaximum,
  placePlotLabel,
  populationDiameter,
  type PlotBox,
  type ScatterRange,
  type scatterData,
} from './scatter-data';

use([ScatterChart, GridComponent, TooltipComponent, CanvasRenderer]);

type Column = ExplorerTable['columns'][number];
type Pixel = [number, number];
type RangeError = 'scatterRangeInvalid' | 'scatterRangePositive';
type RangeDraft = { text: string; error?: RangeError };
type RangeEditor = RangeEdit & { drafts: Partial<Record<number, RangeDraft>> };
type PlotLabel = PlotBox & { text: string; id: string };
interface Annotations {
  x: number | null;
  y: number | null;
  caption: PlotLabel | undefined;
  labels: PlotLabel[];
}
const GRID = { left: 48, right: 18, top: 10, bottom: 26, outerBoundsMode: 'none' } as const;
const PLOT = { gridIndex: 0 };
const EDGES = [0, 1] as const;
const CHART_COLORS = {
  light: {
    axis: '#4f6157',
    grid: '#dfe7dc',
    point: '#31735b',
    active: '#b24e28',
    muted: '#798279',
    outline: '#25443599',
    ring: '#fffef9',
    tooltip: '#fffef9',
    ink: '#182e26',
  },
  dark: {
    axis: '#a9b6c8',
    grid: '#2a3c57',
    point: '#6fd3c1',
    active: '#ff8a5c',
    muted: '#8a99ab',
    outline: '#b3c5d887',
    ring: '#0e1a2b',
    tooltip: '#142338',
    ink: '#eef2f7',
  },
} as const;

@Directive({ selector: 'input[scatterRangeValue]' })
class ScatterRangeValue {
  private readonly field = inject<ElementRef<HTMLInputElement>>(ElementRef).nativeElement;

  @Input({ required: true }) set scatterRangeValue(value: string) {
    const field = this.field;
    if (field.value === value) return;
    // Committing on Tab can fill the next field after it has focus and was selected.
    const allSelected =
      field === field.ownerDocument.activeElement &&
      field.selectionStart === 0 &&
      field.selectionEnd === field.value.length;
    field.value = value;
    if (allSelected) field.select();
  }
}

@Component({
  selector: 'app-explorer-scatter',
  imports: [ScatterRangeValue],
  templateUrl: './explorer-scatter.html',
  styleUrl: './explorer-scatter.scss',
})
export class ExplorerScatter {
  readonly columns = input.required<Column[]>();
  readonly plot = input.required<{ x: Column; y: Column; data: ReturnType<typeof scatterData> }>();
  readonly state = input.required<ScatterAnalysis>();
  readonly activeUnit = input<string | null>(null);
  readonly chosen = output<ExplorerRow>();
  readonly stateChanged = output<Partial<ScatterAnalysis>>();
  readonly settingsChanged = output<boolean>();

  protected readonly i18n = inject(I18n);
  protected readonly grid = GRID;
  private readonly theme = inject(Theme);
  private readonly release = inject(ReleaseState).release;
  private readonly scene = inject(MapScene);
  private readonly destroy = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('plot');
  private readonly brushTarget = viewChild.required<ElementRef<HTMLDivElement>>('brushTarget');
  private readonly rectangle = viewChild.required<ElementRef<HTMLDivElement>>('rectangle');
  private readonly chart = signal<EChartsType | null>(null);
  protected readonly logX = computed(() => this.state().logX);
  protected readonly logY = computed(() => this.state().logY);
  protected readonly brushing = signal(false);
  protected readonly settingsOpen = signal(false);
  protected readonly rangeOpen = signal(false);
  private readonly rangeButton = viewChild.required<ElementRef<HTMLButtonElement>>('rangeButton');
  private readonly rangeInputs = viewChild.required<ElementRef<HTMLDivElement>>('rangeInputs');
  protected readonly colourMode = computed(() => {
    const choice = this.state().colourBy;
    return ['state', 'status', 'none'].includes(choice) ||
      this.colourColumns().some(({ id }) => id === choice)
      ? choice
      : 'state';
  });
  protected readonly sizeByPopulation = computed(() => this.state().sizeByPopulation);
  protected readonly annotations = signal<Annotations>({
    x: null,
    y: null,
    caption: undefined,
    labels: [],
  });
  private readonly municipalityTable = signal<ExplorerTable | undefined>(undefined);
  private readonly lensData = signal<{ lens: Lens; values: readonly MetricValue[] } | undefined>(
    undefined,
  );
  private readonly brush = computed(() => this.state().brush);
  private measureContext?: CanvasRenderingContext2D | null;
  private drag?: { id: number; start: Pixel; box: DOMRect };

  protected readonly x = computed(() => this.plot().x);
  protected readonly y = computed(() => this.plot().y);
  protected readonly data = computed(() => this.plot().data);
  protected readonly hasBrush = computed(() => this.brush() !== null);
  protected readonly edges = EDGES;
  private readonly rangeEditor = linkedSignal({
    source: () => ({ brush: this.brush(), plot: this.plot(), language: this.i18n.language() }),
    computation: ({ brush, plot, language }, previous): RangeEditor => {
      // The parent has echoed our commit. Keep edits already started in the next field.
      if (
        previous?.value.brush === brush &&
        previous.source.plot === plot &&
        previous.source.language === language
      ) {
        return previous.value;
      }
      return { brush, omitted: [!brush, !brush, !brush, !brush], drafts: {} };
    },
  });
  protected readonly rangeDrafts = computed(() => this.rangeEditor().drafts);
  protected readonly rangeAxes = computed(() =>
    ([this.x(), this.y()] as const).map((column, axis) => ({
      letter: axis === 0 ? 'X' : 'Y',
      label:
        column.unit === 'share' ? `${this.i18n.label(column.label)} (%)` : this.axisLabel(column),
      share: column.unit === 'share',
      digits: columnDigits(column),
      log: axis === 0 ? this.logX() : this.logY(),
    })),
  );
  protected readonly rangeText = computed(() => {
    const range = this.rangeEditor().brush;
    if (!range) return [];
    const language = this.i18n.language();
    return orderedRange(range).flatMap((bounds, axis) => {
      const { share, digits, log } = this.rangeAxes()[axis];
      return bounds.map((value) => formatRangeBound(value, language, share, digits, log));
    });
  });
  private readonly rangeDefaults = computed(() => {
    const points = this.data().points;
    if (!points.length) return null;
    return (['x', 'y'] as const).map((key, axis) => {
      let min = points[0][key];
      let max = min;
      for (const point of points) {
        min = Math.min(min, point[key]);
        max = Math.max(max, point[key]);
      }
      const { share, digits, log } = this.rangeAxes()[axis];
      return [
        outwardRangeBound(min, 0, share, digits, log),
        outwardRangeBound(max, 1, share, digits, log),
      ];
    }) as ScatterRange;
  });
  protected readonly brushUnits = computed(() => {
    const range = this.brush();
    return range ? brushedUnits(this.data().points, range) : null;
  });
  private readonly population = computed(() => this.columns().find(({ id }) => id === 'pop.total'));
  private readonly populationUpper = computed(() => {
    const column = this.population();
    if (!column) return 1;
    const values = column.values
      .map((_, index) => numericValue(column, index))
      .filter((value): value is number => value !== null && value > 0)
      .sort((a, b) => a - b);
    return values[Math.floor(Math.max(0, values.length - 1) * 0.99)] ?? 1;
  });
  protected readonly colourColumns = computed(
    () => this.municipalityTable()?.columns ?? this.columns(),
  );
  private readonly colourColumn = computed(() =>
    this.colourColumns().find(({ id }) => id === this.colourMode()),
  );
  protected readonly colourLens = computed(() => {
    const id = this.colourColumn()?.id;
    if (!id) return undefined;
    // Dominant municipal terrain uses the same codes as the map's per-hex terrain.
    const metricId = id === 'terrain.dominant' ? 'terrain.class' : id;
    return this.scene
      .lensGroups()
      .flatMap(({ lenses }) => lenses)
      .find((lens) => lens.metric === metricId && lens.perCapitaOf == null);
  });
  private readonly colourMetric = computed(() => {
    const lens = this.colourLens();
    return lens ? this.release()?.metricsById.get(lens.metric) : undefined;
  });
  protected readonly colourLabel = computed(() => {
    const column = this.colourColumn();
    if (column) return this.axisLabel(column);
    if (this.colourMode() === 'state') return this.i18n.text('scatterState');
    if (this.colourMode() === 'status') return this.i18n.text('municipalityStatus');
    return this.i18n.text('scatterNone');
  });
  private readonly admins = computed(
    () => new Map(this.release()?.units.map((unit) => [unit.id, unit])),
  );
  private readonly colourScale = computed(() => {
    const theme = this.theme.theme();
    const colors = CHART_COLORS[theme];
    const points = this.data().points;
    const missing = { color: colors.muted, label: this.i18n.text('scatterNoValue') };
    const neighbours = { color: colors.muted, label: this.i18n.text('explorerNeighbourAreas') };
    const mode = this.colourMode();
    if (mode === 'state') {
      const states = new Map<string, PlotColour>();
      for (const unit of this.admins().values()) {
        if (unit.level !== 'state' || unit.iso !== 'AT') continue;
        const color = stateColour(unit, theme);
        if (color)
          states.set(unit.id, { color, label: unit.label?.[this.i18n.language()] ?? unit.name });
      }
      return categoryColourScale(
        points,
        states,
        ({ filterParents }) => filterParents.find((id) => states.has(id)),
        neighbours,
        missing,
      );
    }
    if (mode === 'status') {
      const statuses = new Map(
        STATUS_ORDER.map((status) => [
          status as string,
          {
            color: statusColour(status, theme),
            label: this.i18n.text(`municipalityStatus-${status}`),
          },
        ]),
      );
      return categoryColourScale(
        points,
        statuses,
        ({ id }) => this.admins().get(id)?.status,
        neighbours,
        missing,
      );
    }
    const column = this.colourColumn();
    if (!column)
      return {
        legend: [],
        at: () => ({ color: colors.point, label: this.i18n.text('scatterNone') }),
      };
    const lens = this.colourLens();
    const metric = this.colourMetric();
    const data = this.lensData();
    const name = yieldNameOf(lens?.metric);
    const mapTheme = this.scene.mapTheme();
    const style = name
      ? yieldLensStyle(name, mapTheme)
      : lens && metric
        ? lensStyle(metric, lens, data?.lens === lens ? data.values : column.values, [], mapTheme)
        : undefined;
    const language = this.i18n.language();
    const number = cellFormat(column, language);
    const categories = metric?.scale.type === 'categorical' ? metric.scale.categories : [];
    return metricColourScale(
      column,
      style,
      missing,
      (value) =>
        typeof value === 'number'
          ? number(value)
          : this.i18n.label(
              categories.find(({ code }) => code === value)?.label ?? { de: value, en: value },
            ),
      (label) => this.i18n.label(label),
      points.some(({ row }) => publishedValue(column, row.index) === null),
    );
  });
  protected readonly legend = computed(() => this.colourScale().legend);
  private readonly marks = computed(() => {
    const sizeByPopulation = this.sizeByPopulation();
    const population = this.population();
    const upper = this.populationUpper();
    const points = this.data().points;
    const colour = this.colourScale();
    const marks = points.map((point) => {
      const count = population ? numericValue(population, point.row.index) : null;
      return {
        ...point,
        population: count,
        diameter: sizeByPopulation
          ? populationDiameter(count, upper)
          : points.length > 150
            ? 6
            : 10,
        colour: colour.at(point.row),
      };
    });
    if (sizeByPopulation) marks.sort((a, b) => (b.population ?? -1) - (a.population ?? -1));
    return marks;
  });
  private readonly medianX = computed(() => this.axisMedian(this.x(), this.logX()));
  private readonly medianY = computed(() => this.axisMedian(this.y(), this.logY()));
  protected readonly medianDescription = computed(() => {
    const language = this.i18n.language();
    const axes = [
      [this.x(), this.medianX()],
      [this.y(), this.medianY()],
    ] as const;
    return axes
      .map(([column, value]) =>
        value !== null ? `${this.axisLabel(column)} ${cellFormat(column, language)(value)}` : '',
      )
      .filter(Boolean)
      .join(' · ');
  });

  constructor() {
    afterNextRender(() => this.observeChartLayout());
    effect((onCleanup) => {
      const explorer = this.release()?.explorer;
      if (!explorer) return;
      let current = true;
      onCleanup(() => {
        current = false;
      });
      // The panel has already loaded these cached columns. The full list also includes terrain.
      void explorer
        .level('municipality')
        .then((table) => {
          if (current) this.municipalityTable.set(table);
        })
        .catch(() => undefined);
    });
    effect((onCleanup) => {
      const release = this.release();
      const lens = this.colourLens();
      const scale = this.colourMetric()?.scale;
      if (!release || !lens || !scale || scale.type === 'categorical' || yieldNameOf(lens.metric))
        return;
      if (lens.palette !== 'diverging' && scale.breaks?.length) return;
      let current = true;
      onCleanup(() => {
        current = false;
      });
      // Derived classes and the diverging domain must use map values, not visible scatter points.
      void this.scene
        .loadLens(release, lens)
        .then(({ values }) => {
          if (current) this.lensData.set({ lens, values });
        })
        .catch(() => undefined);
    });
    let plottedData: ReturnType<typeof this.data> | undefined;
    effect(() => {
      const chart = this.chart();
      if (!chart) return;
      const { x, y, data } = this.plot();
      const language = this.i18n.language();
      const logX = this.logX();
      const logY = this.logY();
      const colors = CHART_COLORS[this.theme.theme()];
      const marks = this.marks();
      const selected = this.brushUnits();
      const colourLabel = this.colourLabel();
      const uniformColour = this.colourMode() === 'none';
      const tickOptions: Intl.NumberFormatOptions = {
        notation: 'compact',
        maximumSignificantDigits: 3,
      };
      const axis = (log: boolean, column: Column, key: 'x' | 'y') => {
        const tickLabel = explorerNumberFormat(language, column.unit, tickOptions);
        return {
          type: log ? ('log' as const) : ('value' as const),
          scale: true,
          max: log ? logAxisMaximum(data.points, key) : undefined,
          splitNumber: 4,
          axisLabel: {
            color: colors.axis,
            hideOverlap: true,
            formatter: (n: number) => tickLabel.format(n),
          },
          splitLine: { lineStyle: { color: colors.grid } },
        };
      };
      // Tooltips repeat the table cells' text: fixed decimals and the inspector's percentages.
      const tooltipX = cellFormat(x, language);
      const tooltipY = cellFormat(y, language);
      const populationFormat = explorerNumberFormat(language, 'persons');
      chart.setOption(
        {
          animation: false,
          hoverLayerThreshold: 500,
          textStyle: { fontFamily: 'system-ui, sans-serif' },
          grid: GRID,
          xAxis: axis(logX, x, 'x'),
          yAxis: axis(logY, y, 'y'),
          tooltip: {
            renderMode: 'html',
            className: 'scatter-tooltip',
            backgroundColor: colors.tooltip,
            borderColor: colors.grid,
            textStyle: { color: colors.ink },
            hideDelay: 0,
            confine: true,
            formatter: (params: { dataIndex: number; seriesIndex: number }) => {
              const point =
                params.seriesIndex === 0
                  ? marks[params.dataIndex]
                  : marks.find(({ row }) => row.id === this.activeUnit());
              if (!point || this.brushing()) return '';
              const lines = document.createElement('div');
              lines.style.whiteSpace = 'pre-line';
              lines.textContent = [
                point.row.name,
                `${this.axisLabel(x)}  ${tooltipX(point.x)}`,
                `${this.axisLabel(y)}  ${tooltipY(point.y)}`,
                uniformColour
                  ? `${this.i18n.text('scatterColourBy')}  ${point.colour.label}`
                  : `${this.i18n.text('scatterColourBy')} · ${colourLabel}  ${point.colour.label}`,
                `${this.i18n.text('scatterPopulation')}  ${point.population === null ? this.i18n.text('scatterNoValue') : populationFormat.format(point.population)}`,
                ...(selected
                  ? [
                      this.i18n.text(
                        selected.has(point.row.id) ? 'scatterInBrush' : 'scatterOutsideBrush',
                      ),
                    ]
                  : []),
              ].join('\n');
              return lines;
            },
          },
          series: [
            {
              type: 'scatter',
              data: marks.map(({ x, y, diameter, colour, row }) => {
                const inBrush = selected?.has(row.id);
                const muted = inBrush === false;
                return {
                  value: [x, y],
                  symbolSize: diameter,
                  itemStyle: {
                    color: colour.color,
                    opacity: muted ? 0.23 : 1,
                    borderColor: colors.outline,
                    borderWidth: muted ? 0 : inBrush ? 1 : 0.75,
                  },
                };
              }),
              emphasis: { scale: 1.35 },
            },
            {
              type: 'scatter',
              data: untracked(() => this.highlight()),
              symbolSize: 13,
              // The selection has its own visual state. Hover can still show its tooltip.
              emphasis: { disabled: true },
              itemStyle: {
                color: colors.active,
                borderColor: colors.ring,
                borderWidth: 2,
                opacity: 1,
              },
              z: 8,
            },
          ],
        },
        { notMerge: true },
      );
      this.drawAnnotations(chart, marks, logX, logY, this.medianX(), this.medianY());
      const dataChanged = plottedData !== data;
      plottedData = data;
      untracked(() => {
        if (dataChanged && this.brushing()) this.toggleBrush(false);
        if (!this.drag) this.drawBrush();
      });
    });
    effect(() => {
      if (!this.drag) this.drawBrush();
    });
    effect(() => {
      this.chart()?.setOption({ series: [{}, { data: this.highlight() }] });
    });
  }

  private highlight() {
    const active = this.activeUnit();
    const selected = this.brushUnits();
    if (active && selected?.has(active) === false) return [];
    const point = active ? this.data().points.find(({ row }) => row.id === active) : undefined;
    if (!point) return [];
    const color =
      selected && this.colourMode() !== 'none'
        ? this.colourScale().at(point.row).color
        : CHART_COLORS[this.theme.theme()].active;
    return [{ value: [point.x, point.y], itemStyle: { color } }];
  }

  private axisMedian(column: Column, log: boolean): number | null {
    const units = this.municipalityTable()?.units;
    const median = units ? austriaMedian(units, column) : null;
    return log && median !== null && median <= 0 ? null : median;
  }

  protected colourMap(): void {
    const lens = this.colourLens();
    if (lens) void this.scene.changeLens(lens);
  }

  protected toggleSettings(): void {
    const open = !this.settingsOpen();
    this.settingsOpen.set(open);
    this.settingsChanged.emit(open);
  }

  private observeChartLayout(): void {
    const host = this.host().nativeElement;
    let frame: number | undefined;
    const update = () => {
      frame = undefined;
      if (!host.clientWidth || !host.clientHeight) return;
      const chart = this.chart();
      if (!chart) {
        this.initialize(host);
      } else {
        chart.resize();
        this.drawAnnotations(
          chart,
          this.marks(),
          this.logX(),
          this.logY(),
          this.medianX(),
          this.medianY(),
        );
        this.drawBrush();
      }
    };
    const observer = new ResizeObserver(() => {
      frame ??= requestAnimationFrame(update);
    });
    observer.observe(host);
    update();
    this.destroy.onDestroy(() => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    });
  }

  private initialize(host: HTMLDivElement): void {
    const chart = init(host, null, {
      renderer: 'canvas',
      useDirtyRect: true,
      devicePixelRatio: Math.min(2, devicePixelRatio),
    });
    chart.on('click', ({ seriesIndex, dataIndex }) => {
      if (this.brushing() || seriesIndex !== 0 || dataIndex === undefined) return;
      const point = this.marks()[dataIndex];
      if (!point) return;
      const filter = this.brushUnits();
      if (filter && !filter.has(point.row.id)) this.clearBrush();
      this.chosen.emit(point.row);
    });
    const target = this.brushTarget().nativeElement;
    const events = new AbortController();
    const options = { signal: events.signal };
    target.addEventListener('pointerdown', this.startDrag, options);
    target.addEventListener('pointermove', this.moveDrag, options);
    target.addEventListener('pointerup', this.finishDrag, options);
    target.addEventListener('pointercancel', () => this.toggleBrush(false), options);
    target.addEventListener(
      'lostpointercapture',
      () => {
        if (this.drag) this.toggleBrush(false);
      },
      options,
    );
    this.chart.set(chart);
    this.destroy.onDestroy(() => {
      events.abort();
      chart.dispose();
    });
  }

  private drawAnnotations(
    chart: EChartsType,
    marks: ReturnType<typeof this.marks>,
    logX: boolean,
    logY: boolean,
    medianX: number | null,
    medianY: number | null,
  ): void {
    const { left, top, right, bottom } = GRID;
    const bounds = {
      x: left,
      y: top,
      width: chart.getWidth() - left - right,
      height: chart.getHeight() - top - bottom,
    };
    const axisPixel = (axis: 'x' | 'y', value: number | null) => {
      if (value === null || !marks.length) return null;
      const pixel = chart.convertToPixel(
        axis === 'x' ? { xAxisIndex: 0 } : { yAxisIndex: 0 },
        value,
      );
      const [min, size] = axis === 'x' ? [bounds.x, bounds.width] : [bounds.y, bounds.height];
      return typeof pixel === 'number' && pixel >= min && pixel <= min + size ? pixel : null;
    };
    const x = axisPixel('x', medianX);
    const y = axisPixel('y', medianY);
    this.measureContext ??= document.createElement('canvas').getContext('2d');
    const context = this.measureContext;
    if (!context) return;
    context.font = '500 11px system-ui, sans-serif';
    const measure = (text: string): Pixel => [Math.ceil(context.measureText(text).width) + 8, 16];
    const candidates = labelCandidates(marks, logX, logY).map((mark) => ({
      mark,
      pixel: chart.convertToPixel(PLOT, [mark.x, mark.y]) as Pixel,
    }));
    const occupied: PlotBox[] = candidates.map(({ mark, pixel: [x, y] }) => {
      const width = mark.diameter;
      return { x: x - width / 2, y: y - width / 2, width, height: width };
    });
    const captionText = this.i18n.text('scatterMedian');
    const captionOrigin: Pixel = x !== null ? [x, top + 8] : [left + 6, y ?? top];
    const captionBox =
      x !== null || y !== null
        ? placePlotLabel(captionOrigin, 4, measure(captionText), bounds, occupied)
        : undefined;
    const caption = captionBox && { ...captionBox, text: captionText, id: 'median' };
    if (caption) occupied.push(caption);
    const labels: PlotLabel[] = [];
    // Protect the labels' full text inside the chart while allowing them next to edge points.
    const labelBounds = {
      ...bounds,
      y: 2,
      height: bounds.height + top - 2,
      width: chart.getWidth() - left - 2,
    };
    for (const { mark, pixel } of candidates) {
      const { id, name } = mark.row;
      const box = placePlotLabel(
        pixel,
        mark.diameter / 2 + 3,
        measure(name),
        labelBounds,
        occupied,
      );
      if (box) {
        occupied.push(box);
        labels.push({ ...box, text: name, id });
      }
    }
    this.annotations.set({ x, y, caption, labels });
  }

  protected axisLabel(column: Column): string {
    const label = this.i18n.label(column.label);
    const unit = this.i18n.unit(column.unit);
    return unit ? `${label} (${unit})` : label;
  }

  protected toggleRange(): void {
    this.rangeOpen.update((open) => !open);
    if (this.rangeOpen()) {
      afterNextRender(() => this.rangeInputs().nativeElement.querySelector('input')?.focus(), {
        injector: this.injector,
      });
    } else {
      this.rangeEditor.update((editor) => ({ ...editor, drafts: {} }));
    }
  }

  protected editRange(field: number, text: string): void {
    this.setRangeDraft(field, { text });
  }

  protected commitRange(field: number, event?: Event): void {
    event?.preventDefault();
    const editor = this.rangeEditor();
    const draft = editor.drafts[field];
    if (!draft) return;
    const axis = field < 2 ? 0 : 1;
    const side = field % 2 === 0 ? 0 : 1;
    const { share, log } = this.rangeAxes()[axis];
    const bound = parseRangeBound(draft.text, this.i18n.language(), share);
    const error = Number.isNaN(bound)
      ? 'scatterRangeInvalid'
      : log && bound !== null && bound <= 0
        ? 'scatterRangePositive'
        : undefined;
    if (error) {
      this.setRangeDraft(field, { ...draft, error });
      return;
    }
    const defaults = this.rangeDefaults();
    if (!defaults) {
      this.setRangeDraft(field, undefined);
      return;
    }
    const next = editRangeBound(editor, defaults, axis, side, bound);
    this.rangeEditor.set({
      ...next,
      drafts: next.brush ? { ...editor.drafts, [field]: undefined } : {},
    });
    if (editor.brush || next.brush) this.stateChanged.emit({ brush: next.brush });
  }

  protected escapeRange(field: number, event: Event): void {
    event.preventDefault();
    if (this.rangeDrafts()[field]) {
      this.setRangeDraft(field, undefined);
    } else {
      this.toggleRange();
      this.rangeButton().nativeElement.focus();
    }
  }

  private setRangeDraft(field: number, draft: RangeDraft | undefined): void {
    this.rangeEditor.update((editor) => ({
      ...editor,
      drafts: { ...editor.drafts, [field]: draft },
    }));
  }

  protected toggleBrush(enabled = !this.brushing()): void {
    this.brushing.set(enabled);
    if (enabled) this.chart()?.dispatchAction({ type: 'hideTip' });
    else {
      this.drag = undefined;
      this.drawBrush();
    }
  }

  private readonly startDrag = (event: PointerEvent): void => {
    if (!event.isPrimary || event.button !== 0) return;
    const box = this.host().nativeElement.getBoundingClientRect();
    const start: Pixel = [event.clientX - box.left, event.clientY - box.top];
    if (!this.chart()?.containPixel(PLOT, start)) return;
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    this.drag = { id: event.pointerId, start, box };
    this.drawRectangle(start, start);
  };

  private readonly moveDrag = (event: PointerEvent): void => {
    const drag = this.drag;
    if (drag?.id === event.pointerId) {
      this.drawRectangle(drag.start, this.dragPoint(event, drag.box));
    }
  };

  private readonly finishDrag = (event: PointerEvent): void => {
    const drag = this.drag;
    const chart = this.chart();
    if (drag?.id !== event.pointerId || !chart) return;
    const end = this.dragPoint(event, drag.box);
    if (Math.abs(end[0] - drag.start[0]) >= 3 && Math.abs(end[1] - drag.start[1]) >= 3) {
      const [x0, y0] = chart.convertFromPixel(PLOT, drag.start);
      const [x1, y1] = chart.convertFromPixel(PLOT, end);
      this.stateChanged.emit({
        brush: [
          [x0, x1],
          [y0, y1],
        ],
      });
    }
    this.toggleBrush(false);
  };

  private dragPoint(event: PointerEvent, box: DOMRect): Pixel {
    return clampPlotPoint(
      [event.clientX - box.left, event.clientY - box.top],
      [GRID.left, GRID.top],
      [box.width - GRID.right, box.height - GRID.bottom],
    );
  }

  private drawBrush(): void {
    const range = this.brush();
    const chart = this.chart();
    if (!chart) return;
    if (!range) {
      this.rectangle().nativeElement.hidden = true;
      return;
    }
    const [[x0, x1], [y0, y1]] = range;
    const { width, height } = this.host().nativeElement.getBoundingClientRect();
    const min: Pixel = [GRID.left, GRID.top];
    const max: Pixel = [width - GRID.right, height - GRID.bottom];
    this.drawRectangle(
      clampPlotPoint(chart.convertToPixel(PLOT, [x0, y0]) as Pixel, min, max),
      clampPlotPoint(chart.convertToPixel(PLOT, [x1, y1]) as Pixel, min, max),
    );
  }

  private drawRectangle([x0, y0]: Pixel, [x1, y1]: Pixel): void {
    // Pointer moves update this overlay only. The points and rows stay in place until release.
    const rectangle = this.rectangle().nativeElement;
    rectangle.hidden = false;
    rectangle.style.transform = `translate(${Math.min(x0, x1)}px, ${Math.min(y0, y1)}px)`;
    rectangle.style.width = `${Math.abs(x1 - x0)}px`;
    rectangle.style.height = `${Math.abs(y1 - y0)}px`;
  }

  protected clearBrush(): void {
    if (this.brush() === null) return;
    this.stateChanged.emit({ brush: null });
  }
}
