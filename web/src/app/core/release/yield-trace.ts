import { requireValid } from './release-error';

/** Score transforms of `yields/<name>.json` (docs/release-format.md#yields-optional-rules-output). */
export type YieldTransform = 'IDENTITY' | 'SUM' | 'OPEN_GENTLE_SHARE';
const TRANSFORMS: ReadonlySet<string> = new Set<YieldTransform>([
  'IDENTITY',
  'SUM',
  'OPEN_GENTLE_SHARE',
]);

export interface YieldTraceInput {
  metric: string;
  method: string;
  unit: string;
  /** Published fact column; absent when a world has no source coverage for the input. */
  factFile?: string;
  values: (number | null)[];
}

/** Lineage of one yield: the rule, its fixed thresholds and the per-tile inputs and scores. */
export interface YieldTrace {
  metric: string;
  ruleId: string;
  transform: YieldTransform;
  /** Increasing, inclusive thresholds in score units; pip j uses `thresholds[j - 1]`. */
  thresholds: number[];
  inputs: YieldTraceInput[];
  score: (number | null)[];
}

const finiteOrNull = (value: unknown) => value === null || Number.isFinite(value);

/** Validates a trace file against its pip column id and the tile count. */
export function validateYieldTrace(
  raw: unknown,
  metric: string,
  count: number,
  path: string,
): YieldTrace {
  const trace = raw as YieldTrace;
  requireValid(
    trace &&
      trace.metric === metric &&
      typeof trace.ruleId === 'string' &&
      trace.ruleId.length > 0 &&
      TRANSFORMS.has(trace.transform) &&
      Array.isArray(trace.thresholds) &&
      trace.thresholds.length > 0 &&
      trace.thresholds.length <= 5 &&
      trace.thresholds.every(
        (value, index, all) => Number.isFinite(value) && (index === 0 || value > all[index - 1]),
      ) &&
      Array.isArray(trace.score) &&
      trace.score.length === count &&
      trace.score.every(finiteOrNull) &&
      Array.isArray(trace.inputs) &&
      trace.inputs.length > 0 &&
      (trace.transform !== 'IDENTITY' || trace.inputs.length === 1) &&
      (trace.transform !== 'OPEN_GENTLE_SHARE' || trace.inputs.length >= 2) &&
      trace.inputs.every(
        (input) =>
          typeof input?.metric === 'string' &&
          typeof input.method === 'string' &&
          typeof input.unit === 'string' &&
          (input.factFile === undefined || typeof input.factFile === 'string') &&
          Array.isArray(input.values) &&
          input.values.length === count &&
          input.values.every(finiteOrNull),
      ),
    path,
  );
  return trace;
}
