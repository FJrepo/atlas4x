import { requireValid } from './release-error';
import {
  VALUE_STATUSES,
  type Label,
  type Metric,
  type MetricValue,
  type ValueStatus,
} from './release';

export type ExplorerLevel = 'municipality' | 'district';

export interface ExplorerLevelHeader {
  id: ExplorerLevel;
  label: Label;
  count: number;
}

export interface ExplorerColumn {
  id: string;
  level: ExplorerLevel;
  label: Label;
  unit: string;
  kind: Metric['kind'];
  method: Metric['method'];
  aggregation: 'observation' | 'sum' | 'area-mean' | 'dominant' | 'share';
  sources: string[];
  comparisonByCountry?: Partial<Record<string, number>>;
  referencePeriod?: string;
  methodText?: Label;
  coverageByCountry?: Partial<Record<string, { reported: number; total: number }>>;
}

interface Catalog {
  levels: ExplorerLevelHeader[];
  columns: ExplorerColumn[];
}

export interface ExplorerUnit {
  id: string;
  name: string;
  parents: string[];
  tiles: number[];
  labelTile: number;
}

interface Units {
  id: string[];
  name: string[];
  parents: string[][];
  tiles: number[][];
  labelTile: number[];
}

interface ColumnData {
  column: string;
  level: ExplorerLevel;
  values: MetricValue[];
  status?: Partial<Record<string, ValueStatus>>;
}

export interface ExplorerTable {
  units: ExplorerUnit[];
  columns: (ExplorerColumn & ColumnData)[];
  columnErrors?: ReadonlyMap<string, unknown>;
}

export function publishedValue(
  column: ExplorerTable['columns'][number],
  index: number,
): MetricValue {
  return column.status?.[index] ? null : (column.values[index] ?? null);
}

export function numericValue(
  column: ExplorerTable['columns'][number],
  index: number,
): number | null {
  const value = publishedValue(column, index);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export interface PopulationTrend {
  years: number[];
  values: (number[] | null)[];
  status?: Partial<Record<string, ValueStatus>>;
  sources: string[];
}

export interface ExplorerData {
  catalog(): Promise<Catalog>;
  populationTrend?(): Promise<PopulationTrend>;
  level(
    id: ExplorerLevel,
    columnIds?: readonly string[],
    allowPartial?: boolean,
  ): Promise<ExplorerTable>;
}

const POPULATION_TREND = 'explorer/municipality/population-trend.json';
export const EXPLORER_CATALOG = 'explorer/catalog.json';
export const isExplorerLevel = (value: unknown): value is ExplorerLevel =>
  value === 'municipality' || value === 'district';

const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const label = (value: Label) => text(value?.en) && text(value?.de);
const strings = (values: unknown) => Array.isArray(values) && values.every(text);

function units(raw: Units, count: number, tileCount: number, path: string): ExplorerUnit[] {
  requireValid(
    [raw?.id, raw?.name, raw?.parents, raw?.tiles, raw?.labelTile].every(
      (column) => Array.isArray(column) && column.length === count,
    ),
    path,
  );
  return raw.id.map((id, row) => {
    const { name, parents, tiles, labelTile } = {
      name: raw.name[row],
      parents: raw.parents[row],
      tiles: raw.tiles[row],
      labelTile: raw.labelTile[row],
    };
    requireValid(
      text(id) &&
        (row === 0 || raw.id[row - 1] < id) &&
        text(name) &&
        strings(parents) &&
        Array.isArray(tiles) &&
        new Set(tiles).size === tiles.length &&
        tiles.every((tile) => Number.isInteger(tile) && tile >= 0 && tile < tileCount) &&
        tiles.includes(labelTile),
      path,
    );
    return { id, name, parents, tiles, labelTile };
  });
}

function values(data: ColumnData, col: ExplorerColumn, count: number, path: string): ColumnData {
  requireValid(
    data?.column === col.id &&
      data.level === col.level &&
      Array.isArray(data.values) &&
      data.values.length === count &&
      data.values.every(
        (value) =>
          value === null || (col.kind === 'categorical' ? text(value) : Number.isFinite(value)),
      ),
    path,
  );
  validateStatuses(data.status, count, path);
  return data;
}

function validateStatuses(statuses: ColumnData['status'], count: number, path: string): void {
  if (statuses == null) return;
  requireValid(typeof statuses === 'object' && !Array.isArray(statuses), path);
  for (const [index, value] of Object.entries(statuses)) {
    requireValid(
      /^(0|[1-9][0-9]*)$/.test(index) &&
        Number(index) < count &&
        typeof value === 'string' &&
        VALUE_STATUSES.has(value),
      path,
    );
  }
}

function populationTrend(data: PopulationTrend, count: number): PopulationTrend {
  const path = POPULATION_TREND;
  requireValid(
    Array.isArray(data?.years) &&
      data.years.length >= 2 &&
      data.years.every(
        (year, i) => Number.isSafeInteger(year) && year > (data.years[i - 1] ?? 0),
      ) &&
      Array.isArray(data.values) &&
      data.values.length === count &&
      data.values.every(
        (series) =>
          series === null ||
          (Array.isArray(series) &&
            series.length === data.years.length &&
            series.every((value) => Number.isSafeInteger(value) && value >= 0)),
      ) &&
      strings(data.sources),
    path,
  );
  validateStatuses(data.status, count, path);
  return data;
}

function cached<T>(requests: Map<string, Promise<T>>, path: string, load: () => Promise<T>) {
  const existing = requests.get(path);
  if (existing) return existing;
  const request = load().catch((error: unknown) => {
    requests.delete(path);
    throw error;
  });
  requests.set(path, request);
  return request;
}

export function explorerData(
  listed: (path: string) => boolean,
  tileCount: number,
  read: <T>(path: string) => Promise<T>,
): ExplorerData {
  const readCatalog = async (): Promise<Catalog> => {
    const path = EXPLORER_CATALOG;
    const catalog = await read<Catalog>(path);
    requireValid(
      Array.isArray(catalog?.levels) &&
        Array.isArray(catalog?.columns) &&
        catalog.levels.every(
          (level) =>
            isExplorerLevel(level?.id) &&
            label(level.label) &&
            Number.isInteger(level.count) &&
            level.count >= 0 &&
            level.count <= 2_147_483_647,
        ),
      path,
    );
    const levels = new Set(catalog.levels.map(({ id }) => id));
    requireValid(levels.size === catalog.levels.length, path);
    const expected = new Set([
      path,
      ...catalog.levels.map(({ id }) => `explorer/${id}/units.json`),
    ]);
    for (const col of catalog.columns) {
      requireValid(
        levels.has(col?.level) &&
          typeof col.id === 'string' &&
          /^[a-z\d]+(?:\.[a-z\d]+)*$/.test(col.id) &&
          col.id !== 'units' &&
          label(col.label) &&
          text(col.unit) &&
          strings(col.sources) &&
          (col.comparisonByCountry === undefined ||
            (col.level === 'municipality' &&
              col.unit === 'share' &&
              col.comparisonByCountry &&
              typeof col.comparisonByCountry === 'object' &&
              !Array.isArray(col.comparisonByCountry) &&
              Object.entries(col.comparisonByCountry).every(
                ([iso, value]) =>
                  /^[A-Z]{2}$/.test(iso) && typeof value === 'number' && value >= 0 && value <= 1,
              ))) &&
          ['extensive', 'intensive', 'categorical'].includes(col.kind) &&
          ['measured', 'modelled', 'rule'].includes(col.method) &&
          ['observation', 'sum', 'area-mean', 'dominant', 'share'].includes(col.aggregation),
        path,
      );
      const columnPath = `explorer/${col.level}/${col.id}.json`;
      requireValid(!expected.has(columnPath), path);
      expected.add(columnPath);
    }
    for (const file of expected) requireValid(listed(file), file);
    return catalog;
  };

  let catalogRequest: Promise<Catalog> | undefined;
  const catalog = () =>
    (catalogRequest ??= readCatalog().catch((error: unknown) => {
      catalogRequest = undefined;
      throw error;
    }));
  const unitRequests = new Map<string, Promise<ExplorerUnit[]>>();
  const columnRequests = new Map<string, Promise<ExplorerColumn & ColumnData>>();

  const trendRequests = new Map<string, Promise<PopulationTrend>>();
  return {
    catalog,
    ...(listed(POPULATION_TREND) && {
      populationTrend: () =>
        cached(trendRequests, POPULATION_TREND, async () => {
          const header = (await catalog()).levels.find(({ id }) => id === 'municipality');
          requireValid(header, POPULATION_TREND);
          return populationTrend(await read<PopulationTrend>(POPULATION_TREND), header.count);
        }),
    }),
    async level(id, columnIds, allowPartial) {
      const descriptions = await catalog();
      const header = descriptions.levels.find((level) => level.id === id);
      requireValid(header, EXPLORER_CATALOG);
      const prefix = `explorer/${id}/`;
      const unitsPath = prefix + 'units.json';
      const selected = descriptions.columns.filter(
        (col) => col.level === id && (!columnIds || columnIds.includes(col.id)),
      );
      const requests = selected.map((col) => {
        const path = prefix + col.id + '.json';
        return cached(columnRequests, path, async () => {
          const {
            column,
            values: published,
            status,
          } = values(await read<ColumnData>(path), col, header.count, path);
          return { ...col, column, values: published, status };
        });
      });
      const rows = cached(unitRequests, unitsPath, () =>
        read<Units>(unitsPath).then((raw) => units(raw, header.count, tileCount, unitsPath)),
      );
      if (!allowPartial) {
        const [loadedUnits, columns] = await Promise.all([rows, Promise.all(requests)]);
        return { units: loadedUnits, columns };
      }
      const [loadedUnits, settled] = await Promise.all([rows, Promise.allSettled(requests)]);
      return {
        units: loadedUnits,
        columns: settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : [])),
        columnErrors: new Map(
          settled.flatMap((result, i) =>
            result.status === 'rejected' ? [[selected[i].id, result.reason]] : [],
          ),
        ),
      };
    },
  };
}
