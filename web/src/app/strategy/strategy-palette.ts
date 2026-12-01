import type { MetricValue } from '../core/release/release';
import type { LensStyle } from '../map/lens-style';
import type { MapTheme } from '../map/map-theme';
import { REACH } from './movement-graph';

export const CHOKE_BREAKS = [0.005, 0.015, 0.04, 0.08, 0.14];
const CHOKE_COLORS = {
  dark: ['#26363a', '#3f3b3f', '#64494a', '#925b51', '#bf7b58', '#e5a163', '#ffcf88'],
  light: ['#e9e6df', '#e7d6c9', '#ddb59e', '#cd8e73', '#b76650', '#914638', '#662c2a'],
};
const REACH_COLORS = {
  dark: [
    '#273338',
    '#c4e8d5',
    '#b3dcc9',
    '#a0cfbf',
    '#89bfb4',
    '#76aea8',
    '#659c9d',
    '#558c94',
    '#487b87',
    '#3f6a7a',
    '#365a6c',
    '#4d4358',
    '#333946',
    '#e6f5c1',
  ],
  light: [
    '#e6e6df',
    '#286452',
    '#347461',
    '#438472',
    '#569485',
    '#69a499',
    '#7fb4ac',
    '#96c5be',
    '#acd3cf',
    '#c0dedb',
    '#d2e9e6',
    '#c3b4cb',
    '#d3d0d6',
    '#154b36',
  ],
};

export function strategyStyle(mode: 'reach' | 'chokepoints', theme: MapTheme): LensStyle {
  const colors = mode === 'reach' ? REACH_COLORS[theme.id] : CHOKE_COLORS[theme.id];
  const colorFor = (value: MetricValue) => {
    if (typeof value !== 'number') return theme.outside;
    if (mode === 'reach') return colors[value] ?? colors[REACH.beyond];
    if (value <= 0) return colors[0];
    const limit = CHOKE_BREAKS.findIndex((threshold) => value < threshold);
    return colors[limit < 0 ? colors.length - 1 : limit + 1];
  };
  return {
    swatches: [],
    colorFor,
    fogColor: theme.fog(colors[0]),
    fog: theme.fog,
  };
}

export function chokeSwatches(theme: MapTheme): readonly string[] {
  return CHOKE_COLORS[theme.id];
}
