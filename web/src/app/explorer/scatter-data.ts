import { numericValue, type ExplorerTable } from '../core/release/explorer-data';
import type { ExplorerRow } from './explorer-rows';

export interface ScatterPoint {
  row: ExplorerRow;
  x: number;
  y: number;
}

/** Add a little clearance and round up within the observation's order of magnitude. */
export function logAxisMaximum(
  points: readonly ScatterPoint[],
  axis: 'x' | 'y',
): number | undefined {
  const max = points.reduce((largest, point) => Math.max(largest, point[axis]), 0);
  if (max <= 0) return undefined;
  const step = 10 ** (Math.floor(Math.log10(max)) - 1);
  return step > 0 ? Math.ceil((max * 1.05) / step) * step : max;
}

export type ScatterRange = [[number, number], [number, number]];

function median(values: number[]): number | null {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

export function austriaMedian(
  units: ExplorerTable['units'],
  column: ExplorerTable['columns'][number],
) {
  return median(
    units.flatMap(({ id }, index) => {
      const value = id.startsWith('AT:') ? numericValue(column, index) : null;
      return value === null ? [] : [value];
    }),
  );
}

export function populationDiameter(population: number | null, upper: number): number {
  return Math.max(4, Math.min(16, 16 * Math.sqrt(Math.max(0, population ?? 0) / upper)));
}

/** Keep the biggest cities and sample extremes on both axes, even on logarithmic plots. */
export function labelCandidates<T extends ScatterPoint & { population: number | null }>(
  points: readonly T[],
  logX: boolean,
  logY: boolean,
): T[] {
  const largest = points
    .filter(({ population }) => population !== null)
    .sort((a, b) => b.population! - a.population! || a.row.index - b.row.index)
    .slice(0, 8);
  const others = points.filter((point) => !largest.includes(point));
  const distances = (axis: 'x' | 'y', log: boolean) => {
    const values = points.map((point) => (log ? Math.log10(point[axis]) : point[axis]));
    const middle = median(values.slice()) ?? 0;
    let min = Infinity;
    let max = -Infinity;
    for (const value of values) {
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
    const span = max - min;
    return new Map(
      points.map((point, i) => [point, span ? Math.abs(values[i] - middle) / span : 0]),
    );
  };
  const dx = distances('x', logX);
  const dy = distances('y', logY);
  const take = (distance: (point: T) => number) => {
    const candidate = others.reduce<T | undefined>(
      (best, point) => (!best || distance(point) > distance(best) ? point : best),
      undefined,
    );
    if (candidate && distance(candidate) > 0) {
      largest.push(candidate);
      others.splice(others.indexOf(candidate), 1);
    }
  };
  take((point) => dx.get(point)!);
  take((point) => dy.get(point)!);
  take((point) => Math.max(dx.get(point)!, dy.get(point)!));
  return largest;
}

export interface PlotBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function placePlotLabel(
  [x, y]: readonly [number, number],
  offset: number,
  [width, height]: readonly [number, number],
  bounds: PlotBox,
  occupied: readonly PlotBox[],
): PlotBox | undefined {
  const candidates = [offset, offset + 8, offset + 16].flatMap((gap) => [
    [x + gap, y - height / 2],
    [x - gap - width, y - height / 2],
    [x - width / 2, y - gap - height],
    [x - width / 2, y + gap],
    [x + gap, y - gap - height],
    [x - gap - width, y - gap - height],
    [x + gap, y + gap],
    [x - gap - width, y + gap],
  ]);
  for (const [x, y] of candidates) {
    if (
      x >= bounds.x &&
      y >= bounds.y &&
      x + width <= bounds.x + bounds.width &&
      y + height <= bounds.y + bounds.height &&
      occupied.every(
        (box) =>
          x + width + 2 <= box.x ||
          x >= box.x + box.width + 2 ||
          y + height + 2 <= box.y ||
          y >= box.y + box.height + 2,
      )
    )
      return { x, y, width, height };
  }
  return undefined;
}

export function scatterData(
  rows: readonly ExplorerRow[],
  x: ExplorerTable['columns'][number],
  y: ExplorerTable['columns'][number],
  logX: boolean,
  logY: boolean,
) {
  const points: ScatterPoint[] = [];
  let missing = 0;
  let nonPositive = 0;
  for (const row of rows) {
    const xValue = numericValue(x, row.index);
    const yValue = numericValue(y, row.index);
    if (xValue === null || yValue === null) missing++;
    else if ((logX && xValue <= 0) || (logY && yValue <= 0)) nonPositive++;
    else points.push({ row, x: xValue, y: yValue });
  }
  return { points, missing, nonPositive };
}

export function brushedUnits(points: readonly ScatterPoint[], [[x0, x1], [y0, y1]]: ScatterRange) {
  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  const bottom = Math.min(y0, y1);
  const top = Math.max(y0, y1);
  return new Set(
    points
      .filter(({ x, y }) => x >= left && x <= right && y >= bottom && y <= top)
      .map(({ row }) => row.id),
  );
}

/** Prefer a log axis for nonnegative, strongly right-skewed columns. */
export function defaultLogScale(column: ExplorerTable['columns'][number] | undefined): boolean {
  if (!column) return false;
  const values = column.values
    .map((_, index) => numericValue(column, index))
    .filter((value): value is number => value !== null);
  if (values.some((value) => value < 0)) return false;
  if (column.id === 'pop.total') return values.some((value) => value > 0);
  const positive = values.filter((value) => value > 0).sort((a, b) => a - b);
  if (positive.length < 5) return false;
  const median = positive[Math.floor(positive.length / 2)];
  const upper = positive[Math.floor((positive.length - 1) * 0.95)];
  // Avoid suggesting a default that drops many observations.
  return positive.length >= values.length * 0.9 && upper >= median * 8;
}
