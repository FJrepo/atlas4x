import type { Language } from '../core/format';
import type { ScatterRange } from './scatter-data';

type Edge = 0 | 1;
type Bounds = [number, number];

const LOCAL_NUMBER = {
  de: /^[+-]?(?:(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?|,\d+)$/,
  en: /^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)$/,
};

/** Empty input is an open edge. NaN signals invalid input. */
export function parseRangeBound(text: string, language: Language, share: boolean): number | null {
  const value = text.trim();
  if (!value) return null;
  if (!LOCAL_NUMBER[language].test(value)) return NaN;
  const decimal =
    language === 'de' ? value.replaceAll('.', '').replace(',', '.') : value.replaceAll(',', '');
  const number = Number(share ? `${decimal}e-2` : decimal);
  return Number.isFinite(number) ? number : NaN;
}

function rangeFormat(language: Language, share: boolean, options: Intl.NumberFormatOptions) {
  const format = new Intl.NumberFormat(language, {
    style: share ? 'percent' : 'decimal',
    ...options,
  });
  return (value: number) => format.format(value).replace(/\s*%$/, '');
}

export function formatRangeBound(
  value: number,
  language: Language,
  share: boolean,
  digits: number,
  log: boolean,
): string {
  // Keep the text positive when the column's display precision is coarser than the log minimum.
  return rangeFormat(
    language,
    share,
    log && value < 10 ** -(digits + (share ? 2 : 0))
      ? { maximumSignificantDigits: 1 }
      : { minimumFractionDigits: digits, maximumFractionDigits: digits },
  )(value);
}

export function outwardRangeBound(
  value: number,
  side: Edge,
  share: boolean,
  digits: number,
  log: boolean,
): number {
  const roundingMode = side === 0 ? 'floor' : 'ceil';
  const round = (options: Intl.NumberFormatOptions) => {
    const directed = { ...options, roundingMode };
    return parseRangeBound(rangeFormat('en', share, directed)(value), 'en', share)!;
  };
  const rounded = round({ maximumFractionDigits: digits });
  // A rounded zero would invalidate the brush on reopening its shared link.
  return log && rounded === 0 ? round({ maximumSignificantDigits: 1 }) : rounded;
}

export function orderedRange(range: ScatterRange): ScatterRange {
  return range.map(([a, b]): Bounds => [Math.min(a, b), Math.max(a, b)]) as ScatterRange;
}

export interface RangeEdit {
  brush: ScatterRange | null;
  omitted: readonly boolean[];
}

export function editRangeBound(
  current: RangeEdit,
  defaults: ScatterRange,
  axis: Edge,
  side: Edge,
  bound: number | null,
): RangeEdit {
  const brush = orderedRange(current.brush ?? defaults);
  const omitted = [...current.omitted];
  const index = axis * 2 + side;
  brush[axis][side] = bound ?? defaults[axis][side];
  omitted[index] = bound === null;
  // Remember which edges were erased even after their plotted extrema appear in the fields.
  if (brush[axis][0] > brush[axis][1]) {
    brush[axis].reverse();
    [omitted[axis * 2], omitted[axis * 2 + 1]] = [omitted[axis * 2 + 1], omitted[axis * 2]];
  }
  return { brush: omitted.every(Boolean) ? null : brush, omitted };
}

export function clampPlotPoint(
  [x, y]: Bounds,
  [left, top]: Bounds,
  [right, bottom]: Bounds,
): Bounds {
  return [Math.max(left, Math.min(right, x)), Math.max(top, Math.min(bottom, y))];
}
