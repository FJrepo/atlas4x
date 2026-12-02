export type Language = 'de' | 'en';

const SUFFIX: Record<Language, { thousand: string; million: string; billion: string }> = {
  en: { thousand: 'K', million: 'M', billion: 'B' },
  de: { thousand: ' Tsd.', million: ' Mio.', billion: ' Mrd.' },
};

const decimalFormats = new Map<Language, [Intl.NumberFormat, Intl.NumberFormat]>();
const percentFormats = new Map<string, Intl.NumberFormat>();

/**
 * Compact counts for badges: "1.9M", "306K", "9.5K" (de: "1,9 Mio.", "306 Tsd.", "9,5 Tsd.").
 * One decimal below ten units of the suffix, none above. Sub-unit counts show a bound.
 */
export function compactCount(value: number, language: Language): string {
  if (!Number.isFinite(value)) return '–';
  const sign = value < 0 ? '-' : '';
  const absolute = Math.abs(value);
  if (absolute > 0 && absolute < 1) return value > 0 ? '< 1' : '> -1';
  const suffix = SUFFIX[language];
  let formats = decimalFormats.get(language);
  if (!formats) {
    formats = [
      new Intl.NumberFormat(language, { maximumFractionDigits: 0 }),
      new Intl.NumberFormat(language, { maximumFractionDigits: 1 }),
    ];
    decimalFormats.set(language, formats);
  }
  const [whole, oneDecimal] = formats;
  const scaled = (divisor: number, unit: string) => {
    const amount = absolute / divisor;
    const digits = amount < 9.95 ? 1 : 0;
    // 999,950 rounds to "1000K": promote it to the next unit instead.
    if (amount.toFixed(digits) === '1000' && unit !== suffix.billion) return null;
    return sign + (digits ? oneDecimal : whole).format(amount) + unit;
  };
  if (absolute >= 1e9) return scaled(1e9, suffix.billion)!;
  if (absolute >= 1e6) return scaled(1e6, suffix.million) ?? scaled(1e9, suffix.billion)!;
  if (absolute >= 1e3) return scaled(1e3, suffix.thousand) ?? scaled(1e6, suffix.million)!;
  return sign + whole.format(Math.round(absolute));
}

/** Population badges keep whole counts below one million and two decimal places above it. */
export function populationCount(value: number, language: Language): string {
  return formatBounded(value, 1, (amount) =>
    amount.toLocaleString(
      language,
      amount < 1e6
        ? { maximumFractionDigits: 0 }
        : { notation: 'compact', maximumFractionDigits: 2 },
    ),
  );
}

/** Units of count metrics that are allocated to tiles by area or population and so fractional per tile. */
const COUNT_UNITS = new Set(['persons', 'nights', 'monuments', 'jobs']);

export function isAreaUnit(unit: string | null | undefined): boolean {
  return unit === 'ha' || unit === 'km²';
}

export function readingMinimum(unit: string | null | undefined): number {
  if (unit === 'm²' || (unit != null && COUNT_UNITS.has(unit))) return 1;
  if (unit === 'persons/km²' || isAreaUnit(unit)) return 0.1;
  if (unit === 'nights/resident') return 0.01;
  return 0.000001;
}

/** Use a signed bound below the displayed unit, leaving exact zero at zero. */
export function formatBounded(
  value: number,
  minimum: number,
  format: (amount: number) => string,
): string {
  if (value !== 0 && Math.abs(value) < minimum) {
    return `${value > 0 ? '<' : '>'} ${format(Math.sign(value) * minimum)}`;
  }
  return format(value === 0 ? 0 : value);
}

export function withApproximation(text: string, value: number, approximate: boolean): string {
  return approximate && value !== 0 && !/^[<>]/u.test(text) ? `≈ ${text}` : text;
}

export function formatDecimal(value: number, language: Language, digits = 6): string {
  return formatBounded(value, 10 ** -digits, (amount) =>
    amount.toLocaleString(language, { maximumFractionDigits: digits }),
  );
}

export function formatArea(value: number, language: Language): string {
  return Math.abs(value) < 1
    ? formatBounded(value, 0.1, (amount) =>
        amount.toLocaleString(language, { maximumSignificantDigits: 2 }),
      )
    : formatDecimal(value, language, Math.abs(value) >= 10 ? 0 : 1);
}

export interface MetricValueFormat {
  text: string;
  /** True when the value is modelled or estimated and marked with "≈". */
  approximate: boolean;
}

/**
 * Round allocated counts to whole numbers and mark modelled or estimated point readings with "≈".
 */
export function formatValue(
  value: number,
  unit: string | null | undefined,
  method: string | null | undefined,
  language: Language,
): MetricValueFormat {
  const modelled = method === 'modelled' || method === 'estimated';
  const count = modelled && unit != null && COUNT_UNITS.has(unit);
  let text: string;
  if (unit === 'share') text = sharePercent(value, language);
  else if (isAreaUnit(unit)) text = formatArea(value, language);
  else {
    text = formatBounded(value, readingMinimum(unit), (amount) =>
      (count ? Math.round(amount) : amount).toLocaleString(language, { maximumFractionDigits: 6 }),
    );
  }
  const marked = withApproximation(text, value, modelled);
  return { text: marked, approximate: marked !== text };
}

/** Percentage of a share (0..1) with sensible precision: "34 %" (de) / "34%" (en). */
export function percent(share: number, language: Language, digits = share < 0.1 ? 1 : 0): string {
  return formatBounded(share, 10 ** (-digits - 2), shareNumberFormat(language, digits).format);
}

function shareNumberFormat(language: Language, digits = 4): Intl.NumberFormat {
  const key = `${language}:${digits}`;
  let format = percentFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(language, {
      style: 'percent',
      minimumFractionDigits: 0,
      maximumFractionDigits: digits,
    });
    percentFormats.set(key, format);
  }
  return format;
}

/** Inspectable shares keep one decimal place by default and preserve small non-zero percentages. */
export function sharePercent(
  share: number,
  language: Language,
  digits = Math.abs(share) < 0.01 ? 4 : 1,
): string {
  return percent(share, language, digits);
}

/** Explorer columns publish shares as fractions, including when a chart uses a log scale. */
export function explorerNumberFormat(
  language: Language,
  unit: string,
  options?: Intl.NumberFormatOptions,
): Pick<Intl.NumberFormat, 'format'> {
  if (unit === 'share') return shareNumberFormat(language);
  if (!options && isAreaUnit(unit))
    return { format: (value: number) => formatArea(value, language) };
  return new Intl.NumberFormat(language, options ?? { maximumFractionDigits: 6 });
}

/** Money in euros from a value in million EUR: "€15.3 bn" / "15,3 Mrd. €", "€512 m" / "512 Mio. €". */
export function euros(millions: number, language: Language): string {
  if (millions === 0) return '0';
  const options = (digits: number): Intl.NumberFormatOptions => ({
    style: 'currency',
    currency: 'EUR',
    notation: 'compact',
    compactDisplay: 'short',
    maximumFractionDigits: digits,
  });
  const value = millions * 1e6;
  const precision = value >= 1e11 ? 0 : 1;
  const locale = language === 'en' ? 'en-GB' : Math.abs(value) < 1 ? 'de' : 'de-AT';
  return formatBounded(value, 1, (amount) => amount.toLocaleString(locale, options(precision)));
}
