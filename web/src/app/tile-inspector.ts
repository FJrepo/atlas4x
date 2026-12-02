import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  afterRenderEffect,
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
import { I18n, type Message } from './core/i18n/i18n';
import { abbreviationParts, metricAbbreviations } from './core/metric-abbreviations';
import { inspectorPlaceName, type InspectedPlace } from './core/release/inspected-place';
import { compactCount } from './core/format';
import { groupMetrics, type MetricGroup } from './core/release/metric-groups';
import { englishAdminName } from './core/release/places';
import { ReleaseError } from './core/release/release-error';
import { ReleaseState } from './core/release/release-state';
import type { Metric, MetricData } from './core/release/release';
import { formatPeriod } from './core/release/vintage';
import {
  activeLensReading,
  formatInspectorArea,
  inspectorMetricValue,
  inspectorProvenance,
  inspectorReadingText,
  inspectorStatus,
  inspectorZeroReason,
  needsNonResidentialArea,
} from './core/tile-format';
import { DisclosureChevron } from './disclosure-chevron';
import { MapScene } from './map/map-scene';
import { TERRAIN_CLASSES, tileArt, variantOf } from './map/terrain-art';
import { TileBadge } from './map/tile-badge';
import { REACH } from './strategy/movement-graph';
import { StrategyActions } from './strategy/strategy-actions';
import { strategyText, turnLabel } from './strategy/strategy-i18n';
import { CHOKEPOINT_LENS, REACH_LENS } from './strategy/strategy-lenses';
import { parkFootprints } from './wonders/wonder-geography';
import { WonderPicture } from './wonders/wonder-picture';
import { wonderIndexPictureFrame } from './wonders/wonder-index-picture';
import { wonderPlaces } from './wonders/wonders-index-data';
import { WonderCard } from './wonders/wonder-card';
import type { WonderSelection } from './wonders/wonders-index';
import { formatWonderStatistic } from './wonders/wonder-statistic';
import { TileYields } from './yields/tile-yields';
import { YieldIcon } from './yields/yield-icon';
import { hasYields, yieldNameOf } from './yields/yields';

const INSPECTOR_LABELS: Readonly<Partial<Record<string, Message>>> = {
  'gdp.total': 'gdp',
  'workplace.density': 'inspectorWorkplaceDensity',
  'unemployment.aest': 'inspectorUnemploymentRate',
  'unemployment.ams': 'inspectorRegisteredUnemployed',
  'education.secondary': 'inspectorSecondaryAttainment',
  'education.tertiary': 'inspectorTertiaryAttainment',
  'climate.sunshine': 'inspectorSunshine',
  'tourism.summer.nights': 'inspectorSummerNights',
  'tourism.summer.intensity': 'inspectorSummerIntensity',
  'tourism.winter.nights': 'inspectorWinterNights',
  'tourism.winter.intensity': 'inspectorWinterIntensity',
  'ghsl.pop': 'inspectorGhslPopulation',
  'slope.share.lt5': 'inspectorSlopeUnder5',
  'slope.share.lt12': 'inspectorSlopeUnder12',
};

const TERRAIN_OVERVIEW_ORDER = ['terrain.class', 'terrain.passable'];
const PREVIEW_METRICS = [
  'pop.total',
  'gdp.total',
  'education.tertiary',
  'terrain.class',
  'climate.temperature',
  'heritage.monuments',
];

@Component({
  selector: 'app-tile-inspector',
  imports: [
    NgTemplateOutlet,
    DisclosureChevron,
    TileBadge,
    WonderCard,
    WonderPicture,
    StrategyActions,
    TileYields,
    YieldIcon,
  ],
  templateUrl: './tile-inspector.html',
  styleUrls: ['./tile-inspector.scss', './tile-inspector-banner.scss'],
})
export class TileInspector {
  readonly index = input.required<number>();
  readonly place = input<InspectedPlace>();
  readonly wonderDetails = input<WonderSelection>();
  readonly showProfileAction = input(true);
  readonly profile = output<string>();
  readonly closed = output<void>();
  readonly sources = output<{ event: Event; id: string }>();
  protected readonly i18n = inject(I18n);
  protected readonly state = inject(ReleaseState);
  private readonly scene = inject(MapScene);
  protected readonly strategyText = strategyText(this.i18n);
  private readonly destroyRef = inject(DestroyRef);
  private readonly inspectorBody = viewChild.required<ElementRef<HTMLElement>>('inspectorBody');
  private readonly inspectorEnd = viewChild.required<ElementRef<HTMLElement>>('inspectorEnd');
  protected readonly moreBelow = signal(false);
  protected readonly selection = computed(() => this.state.tile(this.index()));
  protected readonly heading = computed(() => {
    const language = this.i18n.language();
    const place = this.place();
    const unit = this.municipality();
    if (language === 'en' && place?.level !== 'lake') {
      const english = place?.englishName || (unit && englishAdminName(unit));
      if (english) return english;
    }
    const tile = this.selection();
    const name = inspectorPlaceName(place, tile.municipality, language);
    if (name) return name;
    if (tile.fog) {
      return tile.country
        ? `${this.i18n.country(tile.country)} · ${this.i18n.text('inspectorNeighbourArea')}`
        : this.i18n.text('inspectorOutsideArea');
    }
    return this.i18n.text('key');
  });
  protected readonly profileId = computed(() => {
    if (!this.state.release()?.explorer) return undefined;
    const place = this.place();
    return place
      ? place.level === 'municipality'
        ? place.id
        : undefined
      : this.selection().municipalityId;
  });
  private readonly municipality = computed(() => {
    const id = this.place()?.id ?? this.selection().municipalityId;
    return this.state.release()?.units?.find((unit) => unit.id === id);
  });
  protected readonly admin = computed(() => {
    const place = this.place();
    const chosen = place?.level === 'municipality' ? place : undefined;
    const context = this.state.tileAdmin(this.index(), chosen?.id);
    const tile = this.selection();
    const municipality = chosen?.name ?? tile.municipality;
    const english = this.i18n.language() === 'en';
    const tileUnit = english
      ? this.state.release()?.units?.find(({ id }) => id === tile.municipalityId)
      : undefined;
    const unit = chosen ? this.municipality() : tileUnit;
    const district = context?.district?.name.replace(/(\S)\(/gu, '$1 (');
    const cityDistrict = municipality && district === `${municipality} (Stadt)`;
    const state = context?.state;
    return {
      municipality: (english && unit && englishAdminName(unit)) || municipality,
      repeatsHeading:
        municipality === this.heading() ||
        (english && unit && englishAdminName(unit) === this.heading()),
      tileMunicipality:
        chosen && chosen.id !== tile.municipalityId
          ? (english && tileUnit && englishAdminName(tileUnit)) || tile.municipality
          : undefined,
      district: cityDistrict || district === municipality ? undefined : district,
      state:
        state && state.name !== municipality && state.name !== district
          ? ((english ? englishAdminName(state) : undefined) ?? state.name)
          : undefined,
      status: context?.status,
    };
  });
  private readonly cityProfile = computed(() => {
    const place = this.place();
    const status = this.municipality()?.status ?? (place ? undefined : this.admin().status);
    return status === 'statutory-city' || status === 'town';
  });
  protected readonly profileShortLabel = computed(() =>
    this.i18n.text(
      this.cityProfile() ? 'inspectorCityProfileShort' : 'inspectorMunicipalityProfileShort',
    ),
  );
  protected readonly profileLabel = computed(() =>
    this.i18n
      .text(this.cityProfile() ? 'inspectorCityProfile' : 'inspectorMunicipalityProfile')
      .replace('{municipality}', () => this.heading()),
  );
  protected readonly showReach = computed(
    () => this.scene.strategyAvailable() && this.scene.strategy.view()?.origin !== this.index(),
  );

  protected startReach(): void {
    void this.scene.startReach(this.index());
  }
  protected readonly openMetric = linkedSignal<number, string | null>({
    source: this.index,
    computation: () => null,
  });
  protected readonly provenance = computed(() =>
    inspectorProvenance(this.i18n, this.state.release()?.metrics ?? []),
  );
  protected readonly readingText = inspectorReadingText;
  protected readonly formatArea = formatInspectorArea;
  protected readonly abbreviationParts = abbreviationParts;
  protected readonly metricAbbreviations = metricAbbreviations;
  protected readonly formatPeriod = formatPeriod;
  protected readonly lensMetric = computed(() => this.scene.activeLens()?.metric);
  protected readonly activeReading = computed(() => {
    const lens = this.scene.activeLens();
    const data = this.scene.activeValues();
    if (!lens || !data) return null;
    const index = this.index();
    const metric = this.scene.activeMetric();
    if (metric) {
      const reading = activeLensReading(
        this.i18n,
        lens,
        metric,
        data,
        index,
        this.scene.legendUnit(),
      );
      const estimatedPopulation =
        metric.id === 'pop.total' && metric.method === 'modelled' && !lens.perCapitaOf;
      return {
        ...reading,
        label: estimatedPopulation ? this.i18n.text('inspectorAllocatedPopulation') : reading.label,
        method: estimatedPopulation && reading.text !== '—' ? '' : reading.method,
        yieldName: yieldNameOf(lens.metric),
      };
    }
    const value = data.values[index];
    const label = this.i18n.label(lens.label);
    if (lens === CHOKEPOINT_LENS && typeof value === 'number') {
      const display = inspectorMetricValue(this.i18n, { unit: 'share', method: 'rule' }, value);
      return {
        label,
        ...display,
        method: this.strategyText('strategyTileShare'),
        yieldName: undefined,
      };
    }
    if (lens === REACH_LENS && typeof value === 'number') {
      const key =
        value === REACH.impassable
          ? 'strategyImpassable'
          : value === REACH.disconnected
            ? 'strategyDisconnected'
            : value === REACH.origin
              ? 'strategyOrigin'
              : value === REACH.beyond
                ? 'strategyBeyond'
                : undefined;
      return {
        label,
        text: key ? this.strategyText(key) : turnLabel(this.strategyText, value),
        unit: '',
        method: '',
        yieldName: undefined,
      };
    }
    return {
      label,
      text: '—',
      unit: '',
      method: inspectorStatus(this.i18n, data.status?.[index]),
      yieldName: undefined,
    };
  });
  protected readonly selectedWonders = computed(() => {
    const tile = this.index();
    const active = this.place()?.id;
    const wonders = this.state.release()?.wonders ?? [];
    return wonders
      .filter((feature) => feature.sites.some((site) => site.tile === tile))
      .sort((a, b) => Number(active === `site:${b.id}`) - Number(active === `site:${a.id}`));
  });
  protected readonly headingWonder = computed(() => {
    const place = this.place();
    return place?.level === 'site'
      ? this.selectedWonders().find((wonder) => place.id === `site:${wonder.id}`)
      : undefined;
  });
  protected readonly sightPicture = computed(() => {
    const wonder = this.headingWonder();
    if (wonder) {
      const site = wonder.sites.find((site) => site.tile === this.index());
      return wonderIndexPictureFrame(wonder, '64', site);
    }
    // Earlier editions publish individual UNESCO sites without a Wonders catalogue.
    const place = this.place();
    if (place?.level !== 'site') return null;
    const site = this.selection().unesco?.find(
      (site) => place.id === `site:unesco-marker:${site.id}`,
    );
    if (!site) return null;
    const property = { id: 'unesco-' + site.id.split('-')[0], kind: 'unesco' } as const;
    return wonderIndexPictureFrame(property, '64', site);
  });
  protected readonly parkShape = computed(() => {
    const park = this.headingWonder();
    const release = this.state.release();
    if (park?.kind !== 'park' || !release) return undefined;
    const values = this.inspectorColumns()['protected.nationalpark']?.data?.values;
    if (!values) return undefined;
    return parkFootprints([park], release, values, wonderPlaces(release.units).states).get(park.id)
      ?.picture;
  });
  protected readonly featureReading = computed(() => {
    const feature = this.headingWonder();
    if (!feature?.statistic) return null;
    const reading = formatWonderStatistic(feature, this.i18n);
    return reading && { ...reading, label: this.i18n.label(feature.statistic.name) };
  });
  /** Yields have their own section (pips and rules) instead of a plain metric group. */
  protected readonly hasYields = computed(() => hasYields(this.state.release()));
  protected readonly populationComparison = computed(() => {
    const metrics = this.state.release()?.metricsById;
    return metrics?.has('pop.total') ? metrics.get('ghsl.pop') : undefined;
  });
  protected readonly metricGroups = computed(() => {
    const comparison = this.populationComparison();
    const groups = groupMetrics(
      (this.state.release()?.metrics ?? []).filter((metric) => metric !== comparison),
    );
    return groups
      .filter(({ id }) => id !== 'yields' || !this.hasYields())
      .map(({ id, metrics }) => {
        const preview = metrics.find(({ id }) => PREVIEW_METRICS.includes(id)) ?? metrics[0];
        if (id !== 'terrainLandCover') return { id, metrics, statistics: [], preview };
        const overview = TERRAIN_OVERVIEW_ORDER.flatMap((id) =>
          metrics.filter((metric) => metric.id === id),
        );
        const statistics = metrics.filter(({ id }) => /^(elev|slope)\./u.test(id));
        const cover = metrics.filter(
          (metric) => !overview.includes(metric) && !statistics.includes(metric),
        );
        return { id, metrics: [...overview, ...cover], statistics, preview };
      });
  });
  protected readonly activeGroup = computed(() => {
    const id = this.lensMetric();
    return this.metricGroups().find(({ metrics, statistics }) =>
      [...metrics, ...statistics].some((metric) => metric.id === id),
    );
  });
  protected readonly headerMetric = computed(() => {
    const metric = this.activeGroup()?.metrics[0];
    const lens = this.scene.activeLens();
    const data = this.scene.activeValues();
    if (!metric || !lens || metric.id !== lens.metric || lens.perCapitaOf || !data) return;
    const index = this.index();
    return { metric, value: data.values[index], status: data.status?.[index] };
  });
  protected readonly sections = computed(() => {
    const groups = this.metricGroups();
    const active = this.activeGroup();
    return [
      ...(active ? [active] : []),
      ...(this.hasYields() ? [{ id: 'yield-section' as const }] : []),
      ...groups.filter((group) => group !== active),
    ];
  });
  private readonly groupOverrides = signal<Partial<Record<MetricGroup | 'statistics', boolean>>>(
    {},
  );
  protected readonly statisticsActive = computed(
    () => this.activeGroup()?.statistics.some(({ id }) => id === this.lensMetric()) ?? false,
  );
  protected readonly inspectorColumns = signal<
    Record<string, { data?: MetricData; error?: string } | undefined>
  >({});
  private readonly terrainColumn = computed(() => this.inspectorColumns()['terrain.class']?.data);
  private readonly forestColumn = computed(() => this.inspectorColumns()['forest.share']?.data);
  private readonly builtColumn = computed(() => this.inspectorColumns()['built.share']?.data);
  private readonly terrainCategory = computed(() => {
    const scale = this.state.release()?.metricsById.get('terrain.class')?.scale;
    const terrain = this.terrainColumn();
    const index = this.index();
    if (scale?.type !== 'categorical' || terrain?.status?.[index]) return;
    return scale.categories.find(({ code }) => code === terrain?.values[index]);
  });
  protected readonly terrainColor = computed(() => this.terrainCategory()?.color);
  protected readonly bannerTerrain = computed(() => {
    if (this.selection().fog) return;
    const code = this.terrainCategory()?.code;
    return TERRAIN_CLASSES.find((terrain) => terrain === code);
  });
  protected readonly badgeFill = computed(() => {
    const theme = this.scene.mapTheme();
    const index = this.index();
    const color = this.terrainColor();
    const base = color ?? theme.noValue;
    if (this.terrainColumn()?.status?.[index] === 'outside') return theme.outside;
    return this.selection().fog ? theme.fog(base) : base;
  });
  protected readonly badgeArt = computed(() => {
    if (!this.terrainColor() || this.selection().fog) return;
    const index = this.index();
    const { q, r } = this.state.release()!.tiles;
    return tileArt(
      this.terrainColumn()?.values[index],
      variantOf(q[index], r[index]),
      this.forestColumn()?.values[index],
      this.builtColumn()?.values[index],
    );
  });

  constructor() {
    afterRenderEffect({
      write: () => {
        this.index();
        const sheet = this.inspectorBody().nativeElement.closest('aside');
        if (sheet?.ownerDocument.defaultView?.matchMedia?.('(width <= 640px)').matches) {
          sheet.scrollTop = 0;
        }
      },
    });
    effect(() => {
      // One representative per group provides the summary without loading its remaining rows.
      const ids = new Set(this.metricGroups().map(({ preview }) => preview.id));
      const comparison = this.openMetric() === 'pop.total' && this.populationComparison();
      if (comparison) ids.add(comparison.id);
      const release = this.state.release();
      // The same detail columns as the map, even when the active view is not Terrain.
      const art = this.selection().fog
        ? ['terrain.class']
        : ['terrain.class', 'forest.share', 'built.share'];
      if (this.headingWonder()?.kind === 'park') art.push('protected.nationalpark');
      for (const id of art) {
        if (release?.metricsById.has(id)) ids.add(id);
      }
      untracked(() => {
        for (const id of ids) {
          if (!Object.hasOwn(this.inspectorColumns(), id)) void this.loadInspectorColumn(id);
        }
      });
    });
    afterNextRender(() => {
      if (typeof IntersectionObserver === 'undefined') return;
      const body = this.inspectorBody().nativeElement;
      // Focus can reach the drawer before its deferred contents finish loading.
      if (body.ownerDocument.activeElement === body.closest('aside')) {
        body.focus({ preventScroll: true });
      }
      const observer = new IntersectionObserver(
        ([end]) => this.moreBelow.set(end.intersectionRatio < 1),
        {
          root: body,
          // Allow for rounding between the last row and the scroll boundary.
          rootMargin: '0px 0px 1px 0px',
          threshold: 1,
        },
      );
      observer.observe(this.inspectorEnd().nativeElement);
      this.destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  protected groupOpen(id: MetricGroup | 'statistics', active: boolean): boolean {
    return this.groupOverrides()[id] ?? active;
  }

  protected groupToggled(
    id: MetricGroup | 'statistics',
    active: boolean,
    open: boolean,
    metrics: readonly Metric[],
  ): void {
    if (open !== this.groupOpen(id, active)) {
      this.groupOverrides.update((groups) => ({ ...groups, [id]: open }));
    }
    if (open) this.openMetricGroup(metrics);
  }

  protected previewText(metric: Metric): string {
    const column = this.inspectorColumns()[metric.id]?.data;
    const index = this.index();
    const value = column?.values[index];
    if (value == null || column?.status?.[index]) return '';
    if (typeof value === 'number' && metric.id === 'pop.total' && value >= 1_000) {
      const prefix = metric.method === 'modelled' ? '≈ ' : '';
      return prefix + compactCount(value, this.i18n.language());
    }
    return this.readingText(this.i18n, this.metricValue(metric, value));
  }

  protected metricValue(metric: Metric, value: number | string) {
    return inspectorMetricValue(this.i18n, metric, value, { compactModelled: true });
  }

  protected displayLabel(metric: Metric): string {
    const key = INSPECTOR_LABELS[metric.id];
    return key ? this.i18n.text(key) : this.i18n.label(metric.label);
  }

  private openMetricGroup(metrics: readonly Metric[]): void {
    const ids = new Set(metrics.map(({ id }) => id));
    if (
      metrics.some(needsNonResidentialArea) &&
      this.state.release()?.metricsById.has('built.nres.area')
    ) {
      ids.add('built.nres.area');
    }
    for (const id of ids) {
      if (!Object.hasOwn(this.inspectorColumns(), id)) void this.loadInspectorColumn(id);
    }
  }

  protected publishedValue(metric: Metric, value: number): string {
    const amount = metric.unit === 'share' ? value * 100 : value;
    return this.readingText(this.i18n, {
      text: this.i18n.number(amount, { maximumSignificantDigits: 15 }),
      unit: metric.unit === 'share' ? '%' : this.i18n.unit(metric.unit, amount),
    });
  }

  protected firstZeroMetric(metrics: readonly Metric[]): string | undefined {
    const columns = this.inspectorColumns();
    const index = this.index();
    return metrics.find(({ id }) => {
      const data = columns[id]?.data;
      return data?.values[index] === 0 && !data.status?.[index];
    })?.id;
  }

  protected zeroReason(metric: Metric): string {
    const data = this.inspectorColumns()['built.nres.area']?.data;
    const index = this.index();
    return inspectorZeroReason(
      this.i18n,
      metric,
      data?.status?.[index] ? undefined : data?.values[index],
    );
  }

  protected async loadInspectorColumn(id: string): Promise<void> {
    const release = this.state.release();
    if (!release) return;
    this.inspectorColumns.update((columns) => ({ ...columns, [id]: {} }));
    try {
      const data = await release.metric(id);
      if (!this.destroyRef.destroyed) {
        this.inspectorColumns.update((columns) => ({ ...columns, [id]: { data } }));
      }
    } catch (error) {
      if (!this.destroyRef.destroyed) {
        const detail = error instanceof ReleaseError ? error.detail : `tiles/${id}.json`;
        this.inspectorColumns.update((columns) => ({ ...columns, [id]: { error: detail } }));
      }
    }
  }

  protected statusText(status?: string): string {
    return inspectorStatus(this.i18n, status);
  }
}
