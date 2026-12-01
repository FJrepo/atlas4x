import type { Message } from '../core/i18n/i18n';
import type { Manifest } from '../core/release/release';

/** The edition tells us which aggregation produced the published municipal columns. */
export function municipalYieldAllocationNote({
  facts,
  releaseId,
}: Pick<Manifest, 'facts' | 'releaseId'>): Message {
  const edition = /^(at|fixture(?:-at)?)-(\d{4})\.(\d+)$/.exec(facts);
  if (!edition) return 'yieldMunicipalityPublished';
  const [, world, year, sequence] = edition;
  const firstWeightedSequence = world === 'at' ? 13 : 5;
  if (Number(year) > 2026 || (year === '2026' && Number(sequence) >= firstWeightedSequence)) {
    return 'yieldMunicipalityAreaWeighted';
  }
  if (world !== 'at' && year === '2026' && sequence === '4') {
    const revision = /\.r(\d+)(?:-public)?$/.exec(releaseId)?.[1];
    if (Number(revision) >= 7) return 'yieldMunicipalityAreaWeighted';
  }
  return 'yieldMunicipalitySum';
}
