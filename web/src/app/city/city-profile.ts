import { ADVISOR_METRICS, advisorBrief } from '../advisors/advice';
import { computed, signal, type DestroyRef, type Signal } from '@angular/core';
import { compactCount, euros, formatValue, percent } from '../core/format';
import { tileKey } from '../core/grid/grid';
import type { I18n, Message } from '../core/i18n/i18n';
import {
  numericValue,
  publishedValue,
  type ExplorerColumn,
  type ExplorerTable,
  type PopulationTrend,
} from '../core/release/explorer-data';
import type { MetricData, Release, ValueStatus } from '../core/release/release';
import {
  POPULATION,
  municipalities,
  municipalityTable,
  rankIn,
  terrainMix,
  type Municipality,
  type MunicipalityColumn,
} from './municipalities';
import { DERIVED, formatGdpPerPerson, rankAmong, valueOf } from './profile';
import { citySourceGroups } from './city-sources';
import { CITY_STRUCTURE_TOPICS, structureRow, type StructureRow } from './city-structure';
import { populationTrendRow } from './city-population-trend';
import type { CityTab } from './city-tabs';
import { YIELDS, yieldMetricId } from '../yields/yields';

const OVERVIEW_COLUMNS = [
  ...ADVISOR_METRICS,
  'area.km2',
  'workplace.density',
  ...YIELDS.map(yieldMetricId),
];
const TOPIC_COLUMNS = {
  people: [
    'education.tertiary',
    'education.secondary',
    'unemployment.aest',
    'unemployment.ams',
    'pop.density',
  ],
  work: ['workplace.total', 'workplace.density'],
  environment: [
    'protected.nationalpark',
    'climate.temperature',
    'climate.precipitation',
    'climate.sunshine',
    'elev.mean',
    'built.share',
  ],
  heritage: ['heritage.monuments', 'tourism.summer.nights', 'tourism.winter.nights'],
} as const;

function structureColumns(tab: CityTab): string[] {
  return CITY_STRUCTURE_TOPICS.filter((topic) => topic.tab === tab).flatMap(({ id, categories }) =>
    categories.flatMap(([suffix]) => [`${id}.${suffix}.count`, `${id}.${suffix}.share`]),
  );
}

/** Published observations and local map features shared by the City View tabs. */
export class CityProfile {
  constructor(
    readonly release: Signal<Release>,
    private readonly cityId: Signal<string>,
    readonly i18n: I18n,
    private readonly destroy: DestroyRef,
  ) {}

  private readonly table = signal<ExplorerTable | null>(null);
  private readonly catalogue = signal<readonly ExplorerColumn[]>([]);
  private readonly pendingTabs = signal<ReadonlySet<CityTab>>(new Set());
  private readonly tabRequestErrors = signal<ReadonlyMap<CityTab, unknown>>(new Map());
  readonly publishedYieldCount = computed(
    () =>
      this.catalogue().filter(({ id }) => YIELDS.some((name) => id === yieldMetricId(name))).length,
  );
  private generation = 0;
  private readonly terrain = signal<MetricData | null>(null);
  readonly error = signal<unknown>(null);
  readonly terrainError = signal(false);
  readonly terrainLoading = signal(false);
  readonly loading = signal(true);
  private readonly rows = computed(() => {
    const table = this.table();
    return table ? municipalities(table, this.release().units) : [];
  });
  readonly city = computed(() => this.rows().find(({ id }) => id === this.cityId()));
  readonly columns = computed(() => this.table()?.columns ?? []);
  readonly byId = computed(
    () => new Map<string, MunicipalityColumn>(this.columns().map((column) => [column.id, column])),
  );
  readonly structureRows = computed(() => {
    const city = this.city();
    if (!city) return [];
    const columns = this.byId();
    return CITY_STRUCTURE_TOPICS.flatMap((topic) => structureRow(topic, columns, city.index) ?? []);
  });

  available(tab: 'people' | 'work' | 'heritage'): boolean {
    const ids = [...TOPIC_COLUMNS[tab], ...structureColumns(tab)];
    return this.catalogue().some(({ id }) => ids.includes(id));
  }

  tabError(tab: CityTab): unknown {
    const error = this.tabRequestErrors().get(tab);
    if (error) return error;
    const ids = this.tabColumns(tab);
    for (const [id, reason] of this.table()?.columnErrors ?? []) {
      if (!ids || ids.includes(id)) return reason;
    }
    return undefined;
  }

  isTabLoading(tab: CityTab): boolean {
    return this.pendingTabs().has(tab);
  }

  private tabColumns(tab: CityTab): readonly string[] | undefined {
    switch (tab) {
      case 'sources':
        return undefined;
      case 'overview':
        // The illustrated standout compares all structural topics after the Overview cards render.
        return [...OVERVIEW_COLUMNS, ...structureColumns('people'), ...structureColumns('work')];
      case 'advisors':
        return [...ADVISOR_METRICS, 'area.km2'];
      case 'work':
        return [
          ...TOPIC_COLUMNS.work,
          POPULATION,
          'gdp.total',
          'area.km2',
          ...structureColumns(tab),
        ];
      case 'heritage':
        return [...TOPIC_COLUMNS.heritage, POPULATION];
      case 'environment':
        return [...TOPIC_COLUMNS.environment, 'area.km2'];
      case 'people':
        return [...TOPIC_COLUMNS.people, POPULATION, 'area.km2', ...structureColumns(tab)];
    }
  }

  structureFor(tab: CityTab): StructureRow[] {
    return this.structureRows().filter(({ topic }) => topic.tab === tab);
  }

  private readonly trend = signal<{ release: Release; data: PopulationTrend | null } | null>(null);
  readonly populationTrend = computed(() => {
    const trend = this.trend();
    const city = this.city();
    if (!city || trend?.release !== this.release()) return null;
    if (!trend.data) return { status: 'missing' as const };
    return { ...populationTrendRow(trend.data, city.index), sources: trend.data.sources };
  });

  async loadPopulationTrend(release: Release): Promise<void> {
    if (!release.explorer?.populationTrend) return;
    const data = await release.explorer.populationTrend().catch(() => null);
    if (!this.destroy.destroyed && release === this.release()) this.trend.set({ release, data });
  }

  /** Published municipalities of the city's country. */
  readonly peers = computed(() => {
    const iso = this.city()?.iso;
    return iso ? this.rows().filter((row) => row.iso === iso) : [];
  });
  readonly comparisonCountry = computed(() => {
    const iso = this.city()?.iso;
    return iso ? this.i18n.country(iso) : '';
  });
  coverageText(count: number, bothSeasons = false): string {
    const label = bothSeasons
      ? count === 1
        ? 'cityOneMunicipalityBothSeasons'
        : 'cityMunicipalitiesBothSeasons'
      : count === 1
        ? 'cityOneMunicipalityWithData'
        : 'cityMunicipalitiesWithData';
    return this.i18n.text(label).replace('{n}', this.i18n.number(count));
  }
  nationalRankLabel(plural = false): string {
    const key = plural ? 'cityNationalRanks' : 'cityNationalRank';
    return this.city()?.iso === 'AT'
      ? this.i18n.text(key)
      : this.i18n.text(`${key}Other`).replace('{country}', this.comparisonCountry());
  }
  readonly terrainMetric = computed(() => this.release().metricsById.get('terrain.class'));
  readonly terrainSources = computed(() => this.terrainMetric()?.sources ?? []);
  readonly footprintSources = computed(() => [
    ...new Set([
      ...(this.columns().find(({ id }) => id === 'area.km2')?.sources ?? []),
      ...(this.release().metricsById.get(POPULATION)?.sources ?? []),
    ]),
  ]);
  readonly credits = computed(
    () => new Map(this.release().credits.map((credit) => [credit.source, credit.name])),
  );
  readonly sourceGroups = computed(() => {
    const release = this.release();
    const city = this.city();
    if (!city) return [];
    return citySourceGroups(
      this.i18n,
      release.credits,
      [
        ...this.columns(),
        ...(this.terrainMetric() ? [this.terrainMetric()!] : []),
        ...this.localWonders(),
      ],
      release.metricsById,
      city.iso,
    );
  });
  private readonly classes = computed(() => {
    const scale = this.terrainMetric()?.scale;
    return new Map(scale?.type === 'categorical' ? scale.categories.map((c) => [c.code, c]) : []);
  });
  readonly mix = computed(() => {
    const city = this.city();
    const terrain = this.terrain();
    return city && terrain
      ? terrainMix(city.tiles, terrain).map(([code, count]) => ({
          code,
          count,
          color: code ? this.classes().get(code)?.color : undefined,
        }))
      : [];
  });

  readonly metrics = computed(() => {
    const city = this.city();
    if (!city) return [];
    const rows = this.rows();
    return this.columns().map((column) => {
      const value = publishedValue(column, city.index);
      return {
        column,
        value,
        national: city.iso ? rankIn(column, city, rows, (row) => row.iso === city.iso) : null,
        states: city.states.map((state) => ({
          name: state.name,
          rank: rankIn(column, city, rows, (row) => row.states.some(({ id }) => id === state.id)),
        })),
        status: column.status?.[city.index] ?? ('unspecified' as const),
      };
    });
  });
  readonly population = computed(() =>
    this.metrics().find(({ column }) => column.id === POPULATION),
  );
  readonly populationValue = computed(() => {
    const city = this.city();
    const value = city && valueOf(this.byId(), POPULATION, city);
    return typeof value === 'number' ? value : null;
  });
  readonly badge = computed(() => {
    const value = this.populationValue();
    return value === null ? '–' : compactCount(value, this.i18n.language());
  });

  /** GDP card: total and per person. */
  readonly gdp = computed(() => {
    const city = this.city();
    const column = this.byId().get('gdp.total');
    if (!city || !column) return null;
    const modelled = column.method === 'modelled';
    const total = valueOf(this.byId(), 'gdp.total', city);
    const perPerson = DERIVED.gdpPerPerson(this.byId(), city);
    const language = this.i18n.language();
    return {
      total: total === null ? null : euros(total, language),
      perPerson: perPerson === null ? null : formatGdpPerPerson(perPerson, language, modelled),
      modelled,
      status: column.status?.[city.index] ?? ('unspecified' as const),
    };
  });

  /** National ranks: population, GDP, GDP per person, tertiary share. */
  readonly nationalRanks = computed(() => {
    const city = this.city();
    const peers = this.peers();
    if (!city || !peers.length) return [];
    const columns = this.byId();
    const entries: { id: string; label: Message; value: (row: Municipality) => number | null }[] = [
      {
        id: POPULATION,
        label: 'cityRankPopulation',
        value: (row) => valueOf(columns, POPULATION, row),
      },
      { id: 'gdp.total', label: 'cityRankGdp', value: (row) => valueOf(columns, 'gdp.total', row) },
      {
        id: 'gdpPerPerson',
        label: 'cityRankGdpPerPerson',
        value: (row) => DERIVED.gdpPerPerson(columns, row),
      },
      {
        id: 'education.tertiary',
        label: 'cityRankTertiary',
        value: (row) => valueOf(columns, 'education.tertiary', row),
      },
    ];
    return entries.flatMap(({ id, label, value }) => {
      if (id !== 'gdpPerPerson' && !columns.has(id)) return [];
      if (id === 'gdpPerPerson' && !(columns.has('gdp.total') && columns.has(POPULATION)))
        return [];
      const rank = rankAmong(value(city), peers.map(value));
      if (!rank) return [];
      return [{ id, label, ...rank }];
    });
  });
  readonly sharedRankCount = computed(() => {
    const ranks = this.nationalRanks();
    const count = ranks[0]?.count;
    return count && ranks.every((rank) => rank.count === count) ? count : null;
  });

  columnTitle(id: string): string {
    return this.columnLabel(id);
  }

  columnLabel(id: string): string {
    const column = this.byId().get(id);
    return column ? this.i18n.label(column.label) : id;
  }

  has(...ids: string[]): boolean {
    return ids.every((id) => this.byId().has(id));
  }

  topicUnavailable(tab: CityTab): string | null {
    const city = this.city();
    if (!city) return null;
    if (tab !== 'people' && tab !== 'work' && tab !== 'environment' && tab !== 'heritage')
      return null;
    if (
      tab === 'environment' &&
      (this.environmentWonders().length ||
        this.lakes().length ||
        (this.terrainMetric() && city.tiles.length))
    )
      return null;
    if (tab === 'heritage' && (this.heritageWonders().length || this.unesco().length)) return null;
    const columns = this.byId();
    const hasData = (row: Municipality) =>
      TOPIC_COLUMNS[tab].some((id) => valueOf(columns, id, row) !== null) ||
      (tab === 'work' && DERIVED.gdpPerPerson(columns, row) !== null);
    if (hasData(city)) return null;
    const country = this.comparisonCountry();
    const scope = country && !this.peers().some(hasData) ? country : city.name;
    return this.i18n.text(`cityNoData_${tab}`).replace('{place}', () => scope);
  }

  number(value: number, digits = 0): string {
    return value.toLocaleString(this.i18n.language(), { maximumFractionDigits: digits });
  }

  share(value: number): string {
    return percent(value, this.i18n.language(), value < 0.1 ? 1 : 0);
  }

  readonly lakes = computed(() => {
    const city = this.city();
    const lakes = this.release().lakes;
    if (!city || !lakes) return [];
    const byName = new Map<string, number>();
    for (const tile of city.tiles) {
      for (const lake of lakes.get(tile) ?? []) {
        byName.set(lake.name, (byName.get(lake.name) ?? 0) + lake.areaKm2);
      }
    }
    return [...byName].sort((a, b) => b[1] - a[1]).map(([name, area]) => ({ name, area }));
  });

  readonly unesco = computed(() => {
    const city = this.city();
    const features = this.release().unesco;
    if (!city || !features) return [];
    const seen = new Map<string, { id: string; name: string }>();
    for (const tile of city.tiles) {
      for (const feature of features.get(tile) ?? []) {
        seen.set(feature.id, { id: feature.id, name: this.i18n.label(feature.name) });
      }
    }
    return [...seen.values()];
  });

  private readonly localWonders = computed(() => {
    const id = this.city()?.id;
    return (
      this.release().wonders?.filter(({ sites }) =>
        sites.some(({ municipalities }) => id && municipalities.includes(id)),
      ) ?? []
    );
  });

  readonly environmentWonders = computed(() =>
    this.localWonders().filter(({ kind }) => kind !== 'unesco' && kind !== 'curated'),
  );
  readonly heritageWonders = computed(() =>
    this.localWonders().filter(({ kind }) => kind === 'unesco' || kind === 'curated'),
  );
  readonly advisorBriefs = computed(() => {
    const city = this.city();
    const table = this.table();
    return city?.iso === 'AT' && table
      ? advisorBrief(
          table,
          this.release().units,
          { kind: 'municipality', id: city.id, name: city.name },
          this.i18n.country('AT'),
          this.i18n.language(),
        )
      : [];
  });

  readonly hasHeritage = computed(
    () =>
      this.available('heritage') ||
      !!this.release().unesco?.size ||
      !!this.heritageWonders().length,
  );

  async load(release = this.release()): Promise<void> {
    const request = ++this.generation;
    const current = () => request === this.generation && !this.destroy.destroyed;
    this.error.set(null);
    this.terrainError.set(false);
    this.terrainLoading.set(false);
    this.terrain.set(null);
    this.loading.set(true);
    this.pendingTabs.set(new Set());
    this.tabRequestErrors.set(new Map());
    this.table.set(null);
    this.catalogue.set([]);
    try {
      const catalog = await release.explorer?.catalog();
      const table = await municipalityTable(release, OVERVIEW_COLUMNS, true);
      if (!current()) return;
      this.catalogue.set(catalog?.columns.filter(({ level }) => level === 'municipality') ?? []);
      this.table.set(table);
    } catch (error) {
      if (current()) this.error.set(error);
    } finally {
      if (current()) this.loading.set(false);
    }
    if (!current() || !this.table()?.units.length || !release.metricsById.has('terrain.class'))
      return;
    this.terrainLoading.set(true);
    try {
      const terrain = await release.metric('terrain.class');
      if (current()) this.terrain.set(terrain);
    } catch {
      if (current()) this.terrainError.set(true);
    } finally {
      if (current()) this.terrainLoading.set(false);
    }
  }

  async loadTab(tab: CityTab, release = this.release()): Promise<void> {
    if (!this.table() || this.isTabLoading(tab)) return;
    const ids = this.tabColumns(tab);
    const loaded = this.byId();
    const missing = this.catalogue()
      .map(({ id }) => id)
      .filter((id) => (!ids || ids.includes(id)) && !loaded.has(id));
    if (!missing.length) return;
    const request = this.generation;
    const current = () => !this.destroy.destroyed && request === this.generation;
    this.pendingTabs.update((pending) => new Set(pending).add(tab));
    this.tabRequestErrors.update((errors) => new Map(errors).set(tab, undefined));
    try {
      const { columns, columnErrors } = await municipalityTable(release, missing, true);
      if (!current()) return;
      const merged = new Map(this.byId());
      const failures = new Map(this.table()?.columnErrors);
      for (const [id, error] of columnErrors ?? []) if (!merged.has(id)) failures.set(id, error);
      for (const column of columns) {
        merged.set(column.id, column);
        failures.delete(column.id);
      }
      this.table.update(
        (table) =>
          table && {
            ...table,
            columnErrors: failures,
            columns: this.catalogue().flatMap(({ id }) => {
              const column = merged.get(id);
              return column ? [column] : [];
            }),
          },
      );
    } catch (error) {
      if (current()) this.tabRequestErrors.update((errors) => new Map(errors).set(tab, error));
    } finally {
      if (current())
        this.pendingTabs.update((pending) => {
          const remaining = new Set(pending);
          remaining.delete(tab);
          return remaining;
        });
    }
  }

  statusText(status: ValueStatus | 'unspecified'): string {
    return this.i18n.text(`status_${status}`);
  }

  key(tile: number): string {
    const { q, r } = this.release().tiles;
    return tileKey(q[tile], r[tile]);
  }

  category(code: string | null): string {
    if (code === null) return this.i18n.text('status_unspecified');
    const category = this.classes().get(code);
    return category ? this.i18n.label(category.label) : code;
  }

  /** A published column value in its display form ("≈" for allocated counts). */
  display(column: MunicipalityColumn, value: number): string {
    return formatValue(value, column.unit, column.method, this.i18n.language()).text;
  }

  count(id: string): string | null {
    const city = this.city();
    const column = this.byId().get(id);
    if (!city || !column) return null;
    const value = numericValue(column, city.index);
    return value === null ? null : this.display(column, value);
  }

  compact(value: number): string {
    return compactCount(value, this.i18n.language());
  }
}
