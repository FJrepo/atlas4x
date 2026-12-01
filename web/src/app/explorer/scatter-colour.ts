import { publishedValue, type ExplorerTable } from '../core/release/explorer-data';
import type { AdminUnit, MunicipalityStatus } from '../core/release/release';
import { classOf, deriveBreaks, type LensStyle } from '../map/lens-style';
import type { ThemeId } from '../map/map-theme';
import { sequentialClass } from '../map/palette';
import type { ExplorerRow } from './explorer-rows';
import type { ScatterPoint } from './scatter-data';

export interface PlotColour {
  color: string;
  label: string;
}

export interface PlotColourScale {
  legend: readonly PlotColour[];
  at: (row: ExplorerRow) => PlotColour;
}

// Alternate warm and cool hues and vary lightness. State codes keep the assignment stable
// across releases, including editions that publish only one Austrian state.
const STATE_COLOURS = [
  { dark: '#f2a93b', light: '#a45d15' },
  { dark: '#38b6e0', light: '#13799b' },
  { dark: '#e8517f', light: '#aa315c' },
  { dark: '#4fd18b', light: '#28794d' },
  { dark: '#a07cf0', light: '#7653aa' },
  { dark: '#f4d03f', light: '#8f6a0a' },
  { dark: '#5b8ff9', light: '#4667be' },
  { dark: '#ff7a59', light: '#c24929' },
  { dark: '#7fd6c2', light: '#167c74' },
] as const;

export const STATUS_ORDER = ['statutory-city', 'town', 'market', 'municipality'] as const;

export function stateColour(unit: AdminUnit, theme: ThemeId): string | undefined {
  return STATE_COLOURS[Number(unit.code) - 1]?.[theme];
}

export function statusColour(status: MunicipalityStatus, theme: ThemeId): string {
  return STATE_COLOURS[[0, 1, 4, 3][STATUS_ORDER.indexOf(status)]][theme];
}

export function categoryColourScale(
  points: readonly ScatterPoint[],
  categories: ReadonlyMap<string, PlotColour>,
  category: (row: ExplorerRow) => string | undefined,
  neighbours: PlotColour,
  missing: PlotColour,
): PlotColourScale {
  const at = (row: ExplorerRow) =>
    row.id.startsWith('AT:') ? (categories.get(category(row) ?? '') ?? missing) : neighbours;
  const used = new Set(points.map(({ row }) => at(row)));
  return {
    at,
    legend: [...categories.values(), neighbours, missing].filter((item) => used.has(item)),
  };
}

export function metricColourScale(
  column: ExplorerTable['columns'][number],
  style: LensStyle | undefined,
  missing: PlotColour,
  format: (value: number | string) => string,
  label: (value: LensStyle['swatches'][number]['label']) => string,
  hasMissing: boolean,
): PlotColourScale {
  // A metric without a tile lens uses quantiles from the release's municipality column.
  const breaks = style
    ? []
    : deriveBreaks(
        column.values.map((_, i) => publishedValue(column, i)),
        true,
      );
  const legend = style
    ? style.swatches.map((swatch) => ({ color: swatch.color, label: label(swatch.label) }))
    : breaks.map((value, i) => ({
        color: sequentialClass(i, breaks.length, column.id),
        label: i === 0 && breaks.length > 1 ? '< ' + format(breaks[1]) : '≥ ' + format(value),
      }));
  return {
    legend: hasMissing ? [...legend, missing] : legend,
    at: ({ index }) => {
      const value = publishedValue(column, index);
      return value === null
        ? missing
        : {
            color:
              style?.colorFor(value) ??
              sequentialClass(classOf(Number(value), breaks), breaks.length, column.id),
            label: format(value),
          };
    },
  };
}
