const SEQUENTIAL_RAMPS = {
  viridis: [
    0x440154, 0x472d7b, 0x3b528b, 0x2c728e, 0x21918c, 0x28ae80, 0x5ec962, 0xaddc30, 0xfde725,
  ],
  gold: [0x442504, 0x5f3800, 0x794e02, 0x926600, 0xab7f00, 0xc4990e, 0xd8b547, 0xecd16d, 0xffee9d],
  berry: [0x470c47, 0x661a5c, 0x88286f, 0xac3680, 0xd1448e, 0xe56c9a, 0xf590aa, 0xffb5bf, 0xffddde],
  blue: [0x082470, 0x0a3b8a, 0x0d53a4, 0x116cbe, 0x1685d8, 0x33a0e8, 0x50bbf7, 0x7dd3ff, 0xb5e9ff],
  green: [0x003823, 0x005030, 0x09693b, 0x1f8345, 0x359d4e, 0x65b35d, 0x8dca6f, 0xb3e183, 0xd8f899],
  ember: [0x580016, 0x78101d, 0x982521, 0xba3922, 0xdb4f1d, 0xee7440, 0xfe9764, 0xfebf9c, 0xfee4d3],
  earth: [0x3f271c, 0x573b2b, 0x704f3a, 0x8a6549, 0xa47c59, 0xb99673, 0xceb18e, 0xe4ccab, 0xfae7c8],
  violet: [
    0x281a65, 0x3f2d81, 0x59409d, 0x7553b9, 0x9367d5, 0xad83e0, 0xc79fea, 0xdfbdf6, 0xf4dcfe,
  ],
};
const RDBU = [
  0x053061, 0x2166ac, 0x4393c3, 0x92c5de, 0xd1e5f0, 0xf7f7f7, 0xfddbc7, 0xf4a582, 0xd6604d,
  0xb2182b, 0x67001f,
];

const TEMPERATURE = [
  0x00386a, 0x01569c, 0x3f78b5, 0x719bc9, 0xa7c0dd, 0xebebeb, 0xdcb2ab, 0xc58479, 0xad594c,
  0x932c21, 0x67160e,
];

export const NO_VALUE = '#d9d9d9';
export const NO_VALUE_HATCH = '#8c8c8c';
export const OUTSIDE = '#efefef';
export const UNKNOWN_CATEGORY = '#ff00ff';
export const TILE_OUTLINE = { color: '#282828', alpha: 0.35 };
export const SELECTION = '#d6006f';

const CHANNEL_SHIFTS = [16, 8, 0];

export function rgb(color: string): number[] {
  const hex = color.slice(1);
  const packed = Number.parseInt(hex.length === 3 ? hex.replace(/./g, '$&$&') : hex, 16);
  return CHANNEL_SHIFTS.map((shift) => (packed >> shift) & 0xff);
}

export function hexColor(r: number, g: number, b: number): string {
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

function clamp01(t: number): number {
  return Number.isNaN(t) ? 0 : Math.max(0, Math.min(1, t));
}

function ramp(anchors: readonly number[], t: number): string {
  const x = clamp01(t) * (anchors.length - 1);
  const i = Math.floor(x);
  const f = x - i;
  const a = anchors[i];
  const b = anchors[Math.min(i + 1, anchors.length - 1)];
  // For RGB channels, JavaScript Math.round has Java's half-up behavior.
  const [red, green, blue] = CHANNEL_SHIFTS.map((shift) => {
    const from = (a >> shift) & 0xff;
    const to = (b >> shift) & 0xff;
    return Math.round(from + (to - from) * f);
  });
  return hexColor(red, green, blue);
}

function sequentialRamp(metric: string): readonly number[] {
  switch (metric.split('.', 1)[0]) {
    case 'gdp':
    case 'workplace':
      return SEQUENTIAL_RAMPS.gold;
    case 'education':
      return SEQUENTIAL_RAMPS.berry;
    case 'water':
    case 'glacier':
      return SEQUENTIAL_RAMPS.blue;
    case 'forest':
    case 'protected':
      return SEQUENTIAL_RAMPS.green;
    case 'elev':
    case 'slope':
    case 'lowland':
    case 'unemployment':
      return SEQUENTIAL_RAMPS.earth;
    case 'heritage':
    case 'tourism':
      return SEQUENTIAL_RAMPS.violet;
    case 'climate':
      if (metric === 'climate.precipitation') return SEQUENTIAL_RAMPS.blue;
      if (metric === 'climate.sunshine') return SEQUENTIAL_RAMPS.ember;
  }
  return SEQUENTIAL_RAMPS.viridis;
}

export function sequentialClass(
  index: number,
  count: number,
  metric = '',
  lighterPopulation = false,
): string {
  const t = count <= 1 ? 0.5 : index / (count - 1);
  const start = lighterPopulation && count > 1 && metric.startsWith('pop.') ? 1 / 8 : 0;
  return ramp(sequentialRamp(metric), start + (1 - start) * clamp01(t));
}

/** Add upper bands to Austria's published population scale without changing the release. */
export function mapClassBreaks(metric: string, breaks: readonly number[]): readonly number[] {
  return metric === 'pop.total' && breaks.at(-1) === 3_400 ? [...breaks, 10_000, 120_000] : breaks;
}

/** Cool-to-warm colours over the actual release range around its tile mean. */
export function temperatureColor(t: number): string {
  return ramp(TEMPERATURE, (t + 1) / 2);
}

export function diverging(t: number): string {
  return ramp(RDBU, (Math.max(-1, Math.min(1, t)) + 1) / 2);
}

/**
 * Neighbour / outside-coverage look (docs/map-palettes.md): keep 35 % of the chroma and compress the
 * lightness into 80..233, so fogged light classes stay darker than OUTSIDE and the map background.
 */
export function fog(color: string): string {
  const [r, g, b] = rgb(color);
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  const channel = (value: number) => {
    const grey = 0.35 * value + 0.65 * luma;
    return Math.round(80 + 0.6 * grey);
  };
  return hexColor(channel(r), channel(g), channel(b));
}

export function latticeFill(outside: string, fade: (color: string) => string = fog): number[] {
  const base = rgb(outside);
  const faded = rgb(fade(outside));
  return base.map((channel, i) => (channel + faded[i]) / 2);
}

export function latticeSeamColor(
  outside: string,
  outline: { color: string; alpha: number } = TILE_OUTLINE,
  fill: readonly number[] = latticeFill(outside),
): string {
  const line = rgb(outline.color);
  const [r, g, b] = fill.map((channel, i) =>
    Math.round(channel + outline.alpha * (line[i] - channel)),
  );
  return hexColor(r, g, b);
}
