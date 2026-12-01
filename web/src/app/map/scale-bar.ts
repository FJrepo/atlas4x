import { WIDTH } from '../core/grid/grid';
import type { Language } from '../core/i18n/i18n';

/** The scale bar aims at this length in CSS pixels. */
export const TARGET_BAR_PX = 100;
/** "Nice" lengths per power of ten. */
const STEPS = [1, 2, 2.5, 5];

/**
 * The nice distance (1, 2, 2.5 or 5 × a power of ten) whose bar is closest to {@link TARGET_BAR_PX}
 * on a log scale, so the bar stays between about 71 and 141 px at every zoom.
 */
export function scaleBar(zoom: number, language: Language): { width: number; label: string } {
  const target = (TARGET_BAR_PX * WIDTH) / zoom;
  const exponent = Math.floor(Math.log10(target));
  let metres = 10 ** exponent;
  for (const power of [exponent - 1, exponent, exponent + 1]) {
    for (const step of STEPS) {
      const candidate = step * 10 ** power;
      if (Math.abs(Math.log(candidate / target)) < Math.abs(Math.log(metres / target)))
        metres = candidate;
    }
  }
  metres = Number(metres.toPrecision(3));
  const [value, unit] = metres >= 1000 ? [metres / 1000, 'km'] : [metres, 'm'];
  return {
    width: (metres * zoom) / WIDTH,
    label: `${value.toLocaleString(language, { maximumSignificantDigits: 3 })} ${unit}`,
  };
}
