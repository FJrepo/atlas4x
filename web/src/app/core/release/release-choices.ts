import type { Language } from '../i18n/i18n';
import type { ReleaseChoice } from './release';

export function releaseChoiceLabels(choices: readonly ReleaseChoice[], language: Language) {
  const labels = choices.map(({ id, title }) => ({
    id,
    label: (typeof title === 'string' ? title : title[language]).trim() || id,
  }));
  const counts = new Map<string, number>();
  for (const { label } of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return labels.map(({ id, label }) => ({
    id,
    label: counts.get(label)! > 1 ? `${label} · ${id}` : label,
  }));
}

/** The edition archive uses published IDs from the index, without development worlds. */
export function archivedEditions(
  choices: readonly ReleaseChoice[],
  activeId: string,
  defaultId: string | null,
): ReleaseChoice[] {
  return choices.filter(
    ({ id }) =>
      id !== activeId && id !== defaultId && !/^(fixture|test|mock|stress)(?:[._+-]|$)/i.test(id),
  );
}
