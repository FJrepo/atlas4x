import {
  euros,
  formatArea,
  formatBounded,
  formatDecimal,
  formatValue,
  isAreaUnit,
  readingMinimum,
  withApproximation,
  type Language,
} from './format';
import type { I18n, Message } from './i18n/i18n';
import { VALUE_STATUSES, type Lens, type Metric, type MetricData } from './release/release';

type InspectorMetric = Pick<Metric, 'unit' | 'method'> & Partial<Pick<Metric, 'id' | 'scale'>>;

const COUNT_SINGULAR: Readonly<Partial<Record<string, Message>>> = {
  persons: 'inspectorOnePerson',
  nights: 'inspectorOneNight',
  jobs: 'inspectorOneJob',
  monuments: 'inspectorOneMonument',
};

// The publisher can round a non-zero value up to the smallest positive step.
const MODEL_STEP: Readonly<Partial<Record<string, number>>> = {
  persons: 0.1,
  'persons/km²': 0.1,
  share: 0.0001,
  'MIO EUR': 0.01,
  nights: 0.1,
  'nights/resident': 0.01,
};

const NON_RESIDENTIAL_ALLOCATIONS = new Set(['gdp.total', 'workplace.total', 'workplace.density']);

/** Categorical codes resolve to the release's localized labels. */
export function metricValue(
  i18n: I18n,
  metric: InspectorMetric,
  value: number | string,
  ratio = false,
): string {
  if (typeof value === 'number') {
    return ratio && metric.unit !== 'share'
      ? formatDecimal(value, i18n.language())
      : formatValue(value, metric.unit, metric.method, i18n.language()).text;
  }
  if (metric.scale?.type === 'categorical') {
    const category = metric.scale.categories.find((category) => category.code === value);
    if (category) return i18n.label(category.label);
  }
  return value;
}

export function inspectorMetricValue(
  i18n: I18n,
  metric: InspectorMetric,
  value: number | string,
  { compactModelled = false } = {},
) {
  if (typeof value === 'string') {
    const text = metricValue(i18n, metric, value);
    return {
      text: metric.method === 'modelled' ? `≈ ${text}` : text,
      unit: i18n.unit(metric.unit),
    };
  }
  let unit = metric.unit;
  const magnitude = Math.abs(value);
  const singular = COUNT_SINGULAR[unit];
  const step = MODEL_STEP[unit];
  const resolution =
    metric.method === 'modelled' && magnitude > 0 && step !== undefined && magnitude <= step
      ? i18n.text('inspectorModelResolution')
      : undefined;
  let unitLabel = i18n.unit(unit, metric.method === 'modelled' ? Math.round(value) : value);
  const display = (text: string, label = unitLabel) => ({
    text: withApproximation(text, magnitude, metric.method === 'modelled'),
    unit: label,
    ...(resolution ? { resolution } : {}),
  });
  const language = i18n.language();
  if (unit === 'm²' && magnitude >= 10_000) {
    const kilometres = magnitude >= 1_000_000;
    unit = kilometres ? 'km²' : 'ha';
    value /= kilometres ? 1_000_000 : 10_000;
    unitLabel = unit;
  } else if (unit === 'km²' && magnitude > 0 && magnitude < 1) {
    unit = 'ha';
    value *= 100;
    unitLabel = unit;
  }
  if (unit === 'ha' && Math.abs(value) > 0 && Math.abs(value) < 0.1) {
    unit = 'm²';
    value *= 10_000;
    unitLabel = unit;
  }
  if (unit === 'MIO EUR' && magnitude > 0 && magnitude < 1) {
    if (magnitude < readingMinimum(unit)) return display(euros(value, language), '');
    const thousands = magnitude >= 0.001;
    value *= thousands ? 1_000 : 1_000_000;
    unitLabel = thousands ? i18n.text('inspectorThousandEuros') : '€';
  }

  if (unit === 'share') unitLabel = '%';
  if (unit === 'nights/resident') unitLabel = i18n.text('inspectorNightsPerResident');
  if (magnitude === 0) return { text: '0', unit: unitLabel };

  if (compactModelled && unit === 'MIO EUR' && metric.method === 'modelled' && magnitude >= 1) {
    const compact = euros(value, language);
    return language === 'de' ? display(compact.replace(/\s*€$/u, ''), '€') : display(compact, '');
  }
  if (singular && magnitude < 1) {
    return display(formatDecimal(value, language, 0), i18n.text(singular));
  }
  if (isAreaUnit(unit)) return display(formatInspectorArea(value, language));
  const amount = unit === 'share' ? value * 100 : value;
  if (Math.abs(amount) < 1) {
    const minimum = unit === 'share' ? 0.0001 : readingMinimum(unit);
    return display(
      formatBounded(amount, minimum, (reading) =>
        i18n.number(reading, { maximumSignificantDigits: 2 }),
      ),
    );
  }
  if (unit === 'MIO EUR' && magnitude < 1) {
    return display(i18n.number(value, { maximumFractionDigits: 1 }));
  }
  if (compactModelled && metric.method === 'modelled' && unit !== 'share' && !singular) {
    return display(i18n.number(amount, { maximumSignificantDigits: 3 }));
  }
  const formatted = formatValue(value, unit, metric.method, language).text;
  return {
    text: formatted.replace(/\s*%$/u, ''),
    unit: unitLabel,
    ...(resolution ? { resolution } : {}),
  };
}

export function inspectorReadingText(
  i18n: I18n,
  { text, unit }: { text: string; unit: string },
): string {
  return !unit || (unit === '%' && i18n.language() === 'en') ? text + unit : `${text} ${unit}`;
}

export function inspectorZeroReason(
  i18n: I18n,
  metric: InspectorMetric,
  nonResidentialArea: number | string | null | undefined,
): string {
  if (
    metric.id === 'built.nres.area' ||
    (nonResidentialArea === 0 && metric.id && NON_RESIDENTIAL_ALLOCATIONS.has(metric.id))
  ) {
    return i18n.text('inspectorZeroNonResidential');
  }
  if (metric.method === 'modelled') return i18n.text('inspectorZeroModelled');
  if (metric.unit === 'share') return i18n.text('inspectorZeroShare');
  return i18n.text('inspectorZeroMeasured');
}

export function needsNonResidentialArea(metric: Pick<Metric, 'id'>): boolean {
  return NON_RESIDENTIAL_ALLOCATIONS.has(metric.id);
}

export function activeLensReading(
  i18n: I18n,
  lens: Lens,
  metric: Metric,
  data: MetricData,
  index: number,
  legendUnit: string,
) {
  const label = i18n.label(lens.label);
  const value = data.values[index];
  if (value == null || data.status?.[index]) {
    return { label, text: '—', unit: '', method: inspectorStatus(i18n, data.status?.[index]) };
  }
  const display = inspectorMetricValue(
    i18n,
    lens.perCapitaOf && metric.unit !== 'share' ? { ...metric, unit: legendUnit } : metric,
    value,
    { compactModelled: true },
  );
  return {
    label,
    text: display.text,
    unit: metric.unit === 'pips' && value === 1 ? i18n.text('inspectorOnePip') : display.unit,
    method: i18n.method(metric.method),
    resolution: display.resolution,
  };
}

export function inspectorProvenance(
  i18n: I18n,
  metrics: readonly Pick<Metric, 'method'>[],
): string {
  return metrics.some(({ method }) => method === 'modelled')
    ? i18n.text('inspectorModelLegend')
    : '';
}

export function inspectorStatus(i18n: I18n, status?: string): string {
  return !status || status === 'missing' ? i18n.text('inspectorNoData') : statusText(i18n, status);
}

export function formatInspectorArea(value: number, language: Language): string {
  const magnitude = Math.abs(value);
  // Keep a visible decimal for small areas.
  return magnitude >= 1 && magnitude < 10
    ? value.toLocaleString(language, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
    : formatArea(value, language);
}

export function statusText(i18n: I18n, status?: string): string {
  return i18n.text(
    status && VALUE_STATUSES.has(status) ? (`status_${status}` as Message) : 'status_unspecified',
  );
}
