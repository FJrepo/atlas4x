/**
 * Lighting for the relief layer. The presets are the ones recommended in tools/relief/README.md
 * ("Dynamic lighting preview"); the gain follows the same formula, normalised so flat open ground keeps
 * its hex colour exactly (the Vienna basin stays neutral; only slopes are lit or shaded).
 */

export type ReliefPresetId = 'night' | 'day' | 'evening';

export interface ReliefPreset {
  id: ReliefPresetId;
  /** Clockwise from grid north, degrees. */
  azimuth: number;
  /** Above the horizon, degrees. */
  elevation: number;
  ambient: number;
  direct: number;
  ambientRgb: readonly [number, number, number];
  directRgb: readonly [number, number, number];
}

export const RELIEF_PRESETS: Readonly<Record<ReliefPresetId, ReliefPreset>> = {
  night: {
    id: 'night',
    azimuth: 315,
    elevation: 35,
    ambient: 0.48,
    direct: 0.52,
    ambientRgb: [0.94, 0.99, 1.07],
    directRgb: [0.83, 0.95, 1.13],
  },
  day: {
    id: 'day',
    azimuth: 225,
    elevation: 52,
    ambient: 0.45,
    direct: 0.55,
    ambientRgb: [1.02, 1.0, 0.97],
    directRgb: [1.1, 1.03, 0.86],
  },
  evening: {
    id: 'evening',
    azimuth: 270,
    elevation: 12,
    ambient: 0.62,
    direct: 0.38,
    ambientRgb: [1.04, 1.0, 0.95],
    directRgb: [1.18, 0.95, 0.68],
  },
};

export type Vec3 = readonly [number, number, number];

/** Light direction in east/north/up: `(sin az · cos el, cos az · cos el, sin el)`. */
export function lightVector(azimuth: number, elevation: number): Vec3 {
  const az = (azimuth * Math.PI) / 180;
  const el = (elevation * Math.PI) / 180;
  return [Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), Math.sin(el)];
}

/** Raw gain of tools/relief: `(ambient·AO·ambientRgb + direct·max(N·L, 0)·directRgb) / (ambient + direct·L.z)`. */
export function rawGain(
  preset: ReliefPreset,
  normal: Vec3,
  ao: number,
  light = lightVector(preset.azimuth, preset.elevation),
): Vec3 {
  const lambert = Math.max(0, normal[0] * light[0] + normal[1] * light[1] + normal[2] * light[2]);
  const denominator = preset.ambient + preset.direct * light[2];
  return [0, 1, 2].map(
    (channel) =>
      (preset.ambient * ao * preset.ambientRgb[channel] +
        preset.direct * lambert * preset.directRgb[channel]) /
      denominator,
  ) as unknown as Vec3;
}

/** Gain of flat, unoccluded ground: the per-channel divisor that keeps flat land neutral. */
export function flatGain(
  preset: ReliefPreset,
  light = lightVector(preset.azimuth, preset.elevation),
): Vec3 {
  return rawGain(preset, [0, 0, 1], 1, light);
}

/** Decodes an east-north-up snorm8 normal (R, G, B bytes) as the reader contract describes. */
export function decodeNormal(red: number, green: number, blue: number): Vec3 {
  const x = (red - 128) / 127;
  const y = (green - 128) / 127;
  const z = (blue - 128) / 127;
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

/**
 * The colour factor applied to the hex fill: `mix(1, gain / flatGain, strength)` per channel. This is the
 * CPU reference for the fragment shader (tests compare the two formulas).
 */
export function reliefFactor(
  preset: ReliefPreset,
  normal: Vec3,
  ao: number,
  strength: number,
  light = lightVector(preset.azimuth, preset.elevation),
): Vec3 {
  const gain = rawGain(preset, normal, ao, light);
  const flat = flatGain(preset, light);
  return [0, 1, 2].map(
    (channel) => 1 + (gain[channel] / flat[channel] - 1) * strength,
  ) as unknown as Vec3;
}

/**
 * Splits a factor into the output of a native multiply blend (`src·dst + dst·(1 − srcα)`), so the relief can
 * brighten as well as darken: α = max(0, 1 − min(f)), rgb = f − 1 + α. Exact for factors up to 2 whose
 * channels differ by at most 1 (relief factors differ by a few per cent).
 */
export function multiplyBlendOutput(factor: Vec3): [number, number, number, number] {
  const alpha = Math.max(0, 1 - Math.min(...factor));
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  return [
    clamp(factor[0] - 1 + alpha),
    clamp(factor[1] - 1 + alpha),
    clamp(factor[2] - 1 + alpha),
    clamp(alpha),
  ];
}

/** Hex widths per CSS pixel at which the in-hex relief starts and reaches full strength. */
export const RELIEF_FADE_START = 12;
export const RELIEF_FADE_END = 36;

/** In-hex fade: 0 at the overview, 1 from about 36 px per hex (smoothstep). */
export function reliefZoomFade(zoom: number): number {
  const t = Math.min(
    1,
    Math.max(0, (zoom - RELIEF_FADE_START) / (RELIEF_FADE_END - RELIEF_FADE_START)),
  );
  return t * t * (3 - 2 * t);
}
