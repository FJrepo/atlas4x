/**
 * Fills of the yield lenses (docs/map-palettes.md#yields-web): a calm six-step ramp per yield from a
 * neutral tile colour (0 pips) to the yield's hue (5 pips), and a calm six-class ramp for the total
 * view. Pips themselves are drawn by the map's pip layer.
 */
import type { Label, MetricValue } from '../core/release/release';
import type { LensStyle, Swatch } from '../map/lens-style';
import type { MapTheme } from '../map/map-theme';
import { hexColor, rgb } from '../map/palette';
import { MAX_PIPS, TOTAL_BREAKS, type YieldName } from './yields';

/** Ramp end points: deep hues on the light map, bright hues on the night map. */
export const YIELD_RAMP_ENDS: Readonly<Record<YieldName, { light: string; dark: string }>> = {
  food: { light: '#3d7a1c', dark: '#a9cf73' },
  production: { light: '#a3461b', dark: '#ec9f72' },
  gold: { light: '#946500', dark: '#e8c76a' },
  science: { light: '#1d5ea6', dark: '#86bdec' },
  culture: { light: '#68399f', dark: '#c3a3ec' },
  tourism: { light: '#a82c5c', dark: '#e38bac' },
};
/** The colour of zero pips: a quiet tile colour, distinct from the no-data and outside fills. */
export const YIELD_RAMP_BASE = { light: '#f1efe7', dark: '#2a3546' } as const;
/** Mix of base → hue for 1–5 pips; 0 pips is the base itself. */
const RAMP_STEPS = [0, 0.2, 0.38, 0.56, 0.77, 1] as const;

function mix(from: string, to: string, t: number): string {
  const a = rgb(from);
  const b = rgb(to);
  const [r, g, blue] = a.map((channel, index) => Math.round(channel + (b[index] - channel) * t));
  return hexColor(r, g, blue);
}

/** The fill for 0–5 pips of a yield in a theme. */
export function yieldRamp(name: YieldName, theme: MapTheme): string[] {
  const base = YIELD_RAMP_BASE[theme.id];
  const end = YIELD_RAMP_ENDS[name][theme.id];
  return RAMP_STEPS.map((t) => mix(base, end, t));
}

/**
 * Total view classes: a calm sage-to-teal ramp on the light map and a slate-to-gold ramp on the night
 * map, both muted enough for the coloured yield badges on top.
 */
export const TOTAL_RAMPS: Readonly<Record<MapTheme['id'], readonly string[]>> = {
  light: ['#f1efe7', '#dde5cd', '#bad2a9', '#8bbb92', '#579a84', '#2b7270'],
  dark: ['#2a3546', '#314d5a', '#3a6966', '#59886b', '#99a665', '#d8c264'],
};

export function totalRamp(theme: MapTheme): string[] {
  return [...TOTAL_RAMPS[theme.id]];
}

export function totalClass(total: number): number {
  for (let index = TOTAL_BREAKS.length - 1; index > 0; index--) {
    if (total >= TOTAL_BREAKS[index]) return index;
  }
  return 0;
}

function style(theme: MapTheme, swatches: Swatch[], fill: (value: number) => string): LensStyle {
  return {
    swatches,
    fogColor: theme.fog(swatches[Math.floor(swatches.length / 2)].color),
    fog: theme.fog,
    colorFor: (value: MetricValue, status) =>
      value === null ? (status === 'outside' ? theme.outside : theme.noValue) : fill(Number(value)),
  };
}

/**
 * A single yield. `labels` names the classes (0–5 pips); the legend upgrades them to the rule's
 * thresholds once the trace is read.
 */
export function yieldLensStyle(
  name: YieldName,
  theme: MapTheme,
  labels?: readonly Label[],
): LensStyle {
  const ramp = yieldRamp(name, theme);
  const swatches = ramp.map((color, pips) => ({
    color,
    label: labels?.[pips] ?? { de: String(pips), en: String(pips) },
  }));
  return style(
    theme,
    swatches,
    (value) => ramp[Math.max(0, Math.min(MAX_PIPS, Math.round(value)))],
  );
}

export function totalLensStyle(theme: MapTheme): LensStyle {
  const ramp = totalRamp(theme);
  const swatches = ramp.map((color, index) => {
    const lower = TOTAL_BREAKS[index];
    const upper = TOTAL_BREAKS[index + 1];
    const text =
      upper === undefined
        ? `≥ ${lower}`
        : lower === upper - 1
          ? `${lower}`
          : `${lower}–${upper - 1}`;
    return { color, label: { de: text, en: text } };
  });
  return style(theme, swatches, (value) => ramp[totalClass(value)]);
}
