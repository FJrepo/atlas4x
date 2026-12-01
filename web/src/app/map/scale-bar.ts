import { WIDTH } from '../core/grid/grid';
import type { Language } from '../core/i18n/i18n';

/** The scale bar aims at this length in CSS pixels. */
export const TARGET_BAR_PX = 100;
/** "Nice" lengths per power of ten. */
const STEPS = [1, 2, 2.5, 5];
const PHONE_STEPS = [1, 1.5, 2, 2.5, 3.5, 5, 7];
const PHONE_MIN_PX = 70;

/**
 * Desktop chooses the closest nice distance on a log scale (about 71–141 px).
 * Phones use finer steps and choose the shortest distance that spans at least 70 px.
 */
export function scaleBar(
  zoom: number,
  language: Language,
  phone = false,
): { width: number; label: string } {
  const targetPixels = phone ? PHONE_MIN_PX : TARGET_BAR_PX;
  const target = (targetPixels * WIDTH) / zoom;
  const exponent = Math.floor(Math.log10(target));
  const steps = phone ? PHONE_STEPS : STEPS;
  let metres = phone ? Infinity : 10 ** exponent;
  for (const power of [exponent - 1, exponent, exponent + 1]) {
    for (const step of steps) {
      const candidate = step * 10 ** power;
      const better = phone
        ? (candidate * zoom) / WIDTH >= PHONE_MIN_PX && candidate < metres
        : Math.abs(Math.log(candidate / target)) < Math.abs(Math.log(metres / target));
      if (better) metres = candidate;
    }
  }
  metres = Number(metres.toPrecision(3));
  const [value, unit] = metres >= 1000 ? [metres / 1000, 'km'] : [metres, 'm'];
  return {
    width: (metres * zoom) / WIDTH,
    label: `${value.toLocaleString(language, { maximumSignificantDigits: 3 })} ${unit}`,
  };
}
