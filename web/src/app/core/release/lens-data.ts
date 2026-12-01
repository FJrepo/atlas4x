import type { MetricData } from './release';

export function perCapita(numerator: MetricData, denominator: MetricData): MetricData {
  const status: NonNullable<MetricData['status']> = {};
  const values = numerator.values.map((value, index) => {
    const people = denominator.values[index];
    if (people === 0) {
      status[index] = 'missing';
      return null;
    }
    if (value === null || people === null) {
      status[index] = numerator.status?.[index] ?? denominator.status?.[index] ?? 'missing';
      return null;
    }
    if (typeof value === 'number' && typeof people === 'number') {
      const ratio = value / people;
      if (Number.isFinite(ratio)) return ratio;
    }
    status[index] = 'missing';
    return null;
  });
  return { metric: numerator.metric, values, status };
}
