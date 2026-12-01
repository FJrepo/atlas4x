import { inject, resource } from '@angular/core';
import { municipalityTable, POPULATION } from '../city/municipalities';
import { ReleaseState } from '../core/release/release-state';

/** City and advisor stops read the same published municipality column. */
export function tourPopulation(active: () => boolean) {
  const release = inject(ReleaseState).release;
  return resource({
    params: () => (active() ? (release() ?? undefined) : undefined),
    loader: ({ params }) => municipalityTable(params, [POPULATION]),
  });
}
