import { sharePercent } from '../core/format';
import type { Label, Lens, Metric, MetricValue, ValueStatus } from '../core/release/release';
import { LIGHT_THEME, type MapTheme } from './map-theme';
import {
  diverging,
  fog,
  mapClassBreaks,
  sequentialClass,
  temperatureColor,
  UNKNOWN_CATEGORY,
} from './palette';

export interface Swatch {
  color: string;
  label: Label;
  code?: string;
  range?: { lower?: Label; upper?: Label };
}

export interface LensStyle {
  readonly swatches: readonly Swatch[];
  readonly ramp?: {
    readonly marks: readonly Label[];
    readonly openTop?: boolean;
    readonly gradient?: string;
    readonly positions?: readonly number[];
  };
  readonly fogColor: string;
  /** The theme's neighbour transform for value colours. */
  readonly fog: (color: string) => string;
  readonly colorFor: (value: MetricValue, status?: ValueStatus) => string;
}

const DERIVED_CLASSES = 6;
export const TERRAIN_ORDER = [
  'plains',
  'grassland',
  'hills',
  'valley',
  'mountains',
  'glacier',
  'water',
];

function terrainRank(code: string): number {
  const rank = TERRAIN_ORDER.indexOf(code);
  return rank < 0 ? TERRAIN_ORDER.length : rank;
}
// The default remains the common palette used by the release conformance corpus.
const CLI_PALETTE: MapTheme = { ...LIGHT_THEME, fog };

export function deriveBreaks(values: readonly MetricValue[], quantile: boolean): number[] {
  const sorted = values.filter((value) => typeof value === 'number').sort((a, b) => a - b);
  if (!sorted.length) return [];
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const breaks = Array.from({ length: DERIVED_CLASSES }, (_, index) =>
    quantile
      ? sorted[Math.floor((index * sorted.length) / DERIVED_CLASSES)]
      : min + ((max - min) * index) / DERIVED_CLASSES,
  );
  return [...new Set(breaks)];
}

export function classOf(value: number, breaks: readonly number[]): number {
  for (let index = breaks.length - 1; index > 0; index--) {
    if (value >= breaks[index]) return index;
  }
  return 0;
}

const localized = (describe: (language: keyof Label) => string): Label => ({
  de: describe('de'),
  en: describe('en'),
});
export function lensStyle(
  metric: Metric,
  lens: Lens,
  values: readonly MetricValue[],
  fogTiles: readonly boolean[] = [],
  theme: MapTheme = CLI_PALETTE,
): LensStyle {
  const scale = metric.scale;
  const format = (value: number, language: keyof Label) =>
    metric.unit === 'share'
      ? sharePercent(value, language, 6)
      : value.toLocaleString(language, { maximumSignificantDigits: 7 });
  const style = (
    swatches: readonly Swatch[],
    sample: string,
    fill: (value: number | string) => string,
    ramp?: LensStyle['ramp'],
  ): LensStyle => ({
    swatches,
    ramp,
    fogColor: theme.fog(sample),
    fog: theme.fog,
    colorFor: (value, status) =>
      value === null ? (status === 'outside' ? theme.outside : theme.noValue) : fill(value),
  });

  if (scale.type === 'categorical') {
    const byCode = new Map(scale.categories.map(({ code, color }) => [code, color]));
    const counts = new Map<string, number>();
    values.forEach((value, index) => {
      if (fogTiles[index] && typeof value === 'string') {
        counts.set(value, (counts.get(value) ?? 0) + 1);
      }
    });
    let sample = scale.categories[0]?.color ?? theme.noValue;
    let most = 0;
    for (const { code, color } of scale.categories) {
      const count = counts.get(code) ?? 0;
      if (count > most) {
        most = count;
        sample = color;
      }
    }
    return style(
      metric.id === 'terrain.class'
        ? [...scale.categories].sort((a, b) => terrainRank(a.code) - terrainRank(b.code))
        : scale.categories,
      sample,
      (value) => byCode.get(String(value)) ?? UNKNOWN_CATEGORY,
    );
  }

  if (lens.palette === 'diverging') {
    const temperature = metric.id === 'climate.temperature';
    const palette = temperature ? temperatureColor : diverging;
    const numeric = values.filter((value) => typeof value === 'number').sort((a, b) => a - b);
    const minValue = numeric[0] ?? 0;
    const maxValue = numeric.at(-1) ?? 0;
    const mean = !temperature
      ? 0
      : minValue === maxValue
        ? minValue
        : numeric.reduce((sum, value) => sum + value, 0) / numeric.length;
    const quantile = (p: number) => numeric[Math.floor(p * numeric.length)] ?? mean;
    const radius = temperature
      ? Math.ceil(Math.max(mean - quantile(0.02), quantile(0.98) - mean))
      : Math.max(Math.abs(minValue), Math.abs(maxValue));
    const low = temperature ? Math.max(minValue, mean - radius) : -radius;
    const high = temperature ? Math.min(maxValue, mean + radius) : radius;
    const fill = (value: number) => palette(radius ? (value - mean) / radius : 0);
    const position = (value: number) => (high > low ? (100 * (value - low)) / (high - low) : 50);
    const ticks = temperature ? [low, mean, high] : [low, low / 2, mean, high / 2, high];
    const stops = [...new Set(ticks)];
    const swatches = stops.map((value) => ({
      color: fill(value),
      label: localized((language) => {
        if (!temperature) return format(value, language);
        const reading = value.toLocaleString(language, { maximumFractionDigits: 1 });
        return value !== mean ? reading : reading + (language === 'de' ? ' Mittel' : ' mean');
      }),
    }));
    const interior = Array.from(
      { length: 9 },
      (_, index) => mean + ((index - 4) / 5) * radius,
    ).filter((v) => low < v && v < high);
    const colors = [low, ...interior, high].map((v) => `${fill(v)} ${position(v)}%`);
    return style(swatches, palette(0.5), (value) => fill(Number(value)), {
      marks: swatches.map(({ label }) => label),
      positions: stops.map(position),
      gradient: low === high ? fill(mean) : `linear-gradient(90deg in srgb, ${colors.join(', ')})`,
    });
  }

  const configured = lens.perCapitaOf == null ? scale.breaks : undefined;
  const displayBreaks = configured?.length ? mapClassBreaks(metric.id, configured) : undefined;
  const openTop = displayBreaks !== undefined && displayBreaks !== configured;
  const breaks = displayBreaks ?? deriveBreaks(values, scale.type === 'quantile');
  const count = Math.max(1, breaks.length);
  const marks = breaks.slice(1).map((value) => localized((language) => format(value, language)));
  const swatches = Array.from({ length: count }, (_, index) => {
    const lower = marks[index - 1];
    const upper = marks[index];
    return {
      color: sequentialClass(index, count, metric.id, theme.id === 'light'),
      range: count === 1 ? undefined : { lower, upper },
      label: localized((language) => {
        if (lower && upper) return `${lower[language]}–${upper[language]}`;
        if (lower) return `≥ ${lower[language]}`;
        if (upper) return `< ${upper[language]}`;
        return language === 'de' ? 'Alle Werte' : 'All values';
      }),
    };
  });
  return style(
    swatches,
    swatches[Math.floor(count / 2)].color,
    (value) => swatches[classOf(Number(value), breaks)].color,
    marks.length
      ? {
          marks: openTop
            ? [...marks.slice(0, -1), localized((language) => '≥ ' + marks.at(-1)![language])]
            : marks,
          openTop,
        }
      : undefined,
  );
}

export function tileFill(
  style: LensStyle,
  value: MetricValue,
  status: ValueStatus | undefined,
  isFog: boolean,
): string {
  const color = style.colorFor(value, status);
  // The CLI applies fog to data fills and keeps the prescribed missing/outside colors.
  return isFog && value !== null ? style.fog(color) : color;
}

export function isHatched(value: MetricValue, status?: ValueStatus): boolean {
  return value === null && status !== 'outside';
}
