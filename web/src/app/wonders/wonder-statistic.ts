import type { I18n } from '../core/i18n/i18n';
import type { WonderFeature } from '../core/release/wonder-features';

export const MODEL_POINT = 'highest-dem-cell';

export function formatWonderStatistic(wonder: WonderFeature, i18n: Pick<I18n, 'number' | 'text'>) {
  const stat = wonder.statistic;
  if (!stat || (stat.unit === 'sites' && stat.value < 2)) return null;

  const places = stat.unit === 'km²' && stat.value < 100 ? 1 : 0;
  const value =
    (wonder.id === MODEL_POINT ? '≈ ' : '') +
    i18n.number(stat.value, { minimumFractionDigits: places, maximumFractionDigits: places });
  const unit = stat.unit === 'sites' ? i18n.text('wonderLocations') : stat.unit;
  return { value, unit, text: value + ' ' + unit };
}
