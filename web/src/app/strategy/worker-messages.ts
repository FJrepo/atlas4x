import type { Manifest } from '../core/release/release';
import type { ClosureImpact } from './closure-impact';
import type { Chokepoints, Closure } from './movement-graph';
import type { ValleyNote } from './kleinwalsertal';

export interface Edition {
  releaseId: string;
  strictHashes: boolean;
  files: Manifest['files'];
  countries: Manifest['countries'];
  q: Int32Array;
  r: Int32Array;
  country: (string | null)[];
  placesPath?: string;
}

export type StrategyJob =
  | { type: 'reach'; origin: number }
  | { type: 'chokepoints'; includeFog: boolean }
  | { type: 'closure'; closure: Closure };

export type StrategyRequest =
  { type: 'edition'; edition: Edition } | (StrategyJob & { id: number });

export type StrategyResponse =
  | { id: number; type: 'reach'; bands: Uint8Array<ArrayBuffer>; valleyNote: ValleyNote | null }
  | {
      id: number;
      type: 'chokepoints';
      scores: Chokepoints;
      corridors: Uint8Array<ArrayBuffer>;
      townCount: number;
      fogTownCount: number;
    }
  | { id: number; type: 'closure'; impact: ClosureImpact | null }
  | { id: number; type: 'error' };
