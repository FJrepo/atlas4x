import { packReliefPixels, unpackRelief } from './relief-pack';
import {
  decodeNormal,
  flatGain,
  lightVector,
  multiplyBlendOutput,
  rawGain,
  RELIEF_PRESETS,
  reliefFactor,
  reliefZoomFade,
  type Vec3,
} from './relief-light';

describe('relief light', () => {
  it('points the light like tools/relief: azimuth clockwise from north, in east/north/up', () => {
    const [x, y, z] = lightVector(315, 35);
    expect(x).toBeLessThan(0);
    expect(y).toBeGreaterThan(0);
    expect(Math.hypot(x, y, z)).toBeCloseTo(1, 12);
    expect(z).toBeCloseTo(Math.sin((35 * Math.PI) / 180), 12);
    const [dx, dy] = lightVector(225, 52);
    expect(dx).toBeLessThan(0);
    expect(dy).toBeLessThan(0);
  });

  it('matches the preview formula and keeps flat open ground exactly neutral', () => {
    for (const preset of Object.values(RELIEF_PRESETS)) {
      const flat = flatGain(preset);
      const preview = rawGain(preset, [0, 0, 1], 1);
      expect(preview).toEqual(flat);
      for (const value of reliefFactor(preset, [0, 0, 1], 1, preset.id === 'night' ? 0.85 : 0.75)) {
        expect(value).toBeCloseTo(1, 12);
      }
    }
  });

  it('lights slopes that face the light and shades the others', () => {
    const night = RELIEF_PRESETS.night;
    const facing = decodeNormal(128 - 60, 128 + 60, 220);
    const away = decodeNormal(128 + 60, 128 - 60, 220);
    const lit = reliefFactor(night, facing, 1, 0.85);
    const dark = reliefFactor(night, away, 1, 0.85);
    expect(Math.min(...lit)).toBeGreaterThan(1);
    expect(Math.max(...dark)).toBeLessThan(1);
    // Cool moonlight: the lit side gains more blue than red; daylight the other way round.
    expect(lit[2]).toBeGreaterThan(lit[0]);
    const day = RELIEF_PRESETS.day;
    const sunny = reliefFactor(day, decodeNormal(128 - 60, 128 - 60, 220), 1, 0.75);
    expect(sunny[0]).toBeGreaterThan(sunny[2]);
    // Occlusion only darkens.
    expect(Math.max(...reliefFactor(night, [0, 0, 1], 0.6, 0.85))).toBeLessThan(1);
  });

  it('encodes factors up to 2 whose channels differ by at most 1 for the native multiply blend', () => {
    const dst: Vec3 = [0.7, 0.5, 0.3];
    for (const factor of [
      [1, 1, 1],
      [0.62, 0.7, 0.8],
      [1.3, 1.1, 0.9],
      [1.5, 1.6, 1.7],
      [0.4, 1.3, 1],
    ] as Vec3[]) {
      const [r, g, b, a] = multiplyBlendOutput(factor);
      // GL: src.rgb * dst + dst * (1 - src.a)
      const out = [r, g, b].map((channel, i) => channel * dst[i] + dst[i] * (1 - a));
      out.forEach((value, i) => expect(value).toBeCloseTo(dst[i] * factor[i], 12));
      for (const channel of [r, g, b, a]) {
        expect(channel).toBeGreaterThanOrEqual(0);
        expect(channel).toBeLessThanOrEqual(1);
      }
    }
  });

  it('fades the in-hex relief in from 12 to 36 px per hex', () => {
    expect(reliefZoomFade(8)).toBe(0);
    expect(reliefZoomFade(12)).toBe(0);
    expect(reliefZoomFade(24)).toBeCloseTo(0.5, 12);
    expect(reliefZoomFade(36)).toBe(1);
    expect(reliefZoomFade(240)).toBe(1);
  });
});

describe('relief texture packing', () => {
  it('keeps the normal bytes and AO in one opaque texture', () => {
    const normal = Uint8ClampedArray.of(128, 128, 255, 255, 30, 200, 140, 255);
    const ao = Uint8ClampedArray.of(255, 255, 255, 255, 90, 90, 90, 255);
    expect([...packReliefPixels(normal, ao)]).toEqual([128, 128, 255, 255, 30, 200, 90, 255]);
    expect(() => packReliefPixels(normal, ao.subarray(0, 4))).toThrow();
  });

  it('rebuilds the up component within the 8-bit quantisation of the contract decode', () => {
    expect(unpackRelief(128, 128, 255).normal).toEqual([0, 0, 1]);
    let worst = 0;
    for (let x = -1; x <= 1; x += 0.05) {
      for (let y = -1; y <= 1; y += 0.05) {
        const z2 = 1 - x * x - y * y;
        // Slopes up to about 70° (published Alpine normals stay well below this).
        if (z2 < 0.12) continue;
        const bytes = [x, y, Math.sqrt(z2)].map((value) => Math.round(value * 127 + 128));
        const contract = decodeNormal(bytes[0], bytes[1], bytes[2]);
        const packed = unpackRelief(bytes[0], bytes[1], 0).normal;
        worst = Math.max(worst, ...contract.map((value, i) => Math.abs(value - packed[i])));
      }
    }
    expect(worst).toBeLessThan(0.03);
  });
});
