import { expect, test } from 'vitest';
import { municipalYieldAllocationNote } from './municipal-yield-allocation';

test.each([
  ['at-2026.12', 'at-2026.12+rules-0.4.0.r2-public', 'yieldMunicipalitySum'],
  ['at-2026.13', 'at-2026.13+rules-0.4.0', 'yieldMunicipalityAreaWeighted'],
  ['fixture-2026.4', 'fixture-2026.4+rules-0.4.0.r6', 'yieldMunicipalitySum'],
  ['fixture-at-2026.4', 'fixture-at-2026.4+rules-0.4.0.r7-public', 'yieldMunicipalityAreaWeighted'],
  ['fixture-2026.5', 'fixture-2026.5+rules-0.4.1', 'yieldMunicipalityAreaWeighted'],
  ['fixture-at-2026.5', 'fixture-at-2026.5+rules-0.4.1-public', 'yieldMunicipalityAreaWeighted'],
  ['other-2026.1', 'other-2026.1+rules-0.4.0', 'yieldMunicipalityPublished'],
])('explains the published allocation for %s (%s)', (facts, releaseId, expected) => {
  expect(municipalYieldAllocationNote({ facts, releaseId })).toBe(expected);
});
