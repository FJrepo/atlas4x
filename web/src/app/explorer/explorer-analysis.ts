import { DEFAULT_COLUMN_SET, type ColumnSetId } from './explorer-columns';
import type { ScatterRange } from './scatter-data';

export interface ScatterAnalysis {
  axisX: string;
  axisY: string;
  logX: boolean;
  logY: boolean;
  colourBy: string;
  sizeByPopulation: boolean;
  brush: ScatterRange | null;
}

export interface ExplorerAnalysis {
  query: string;
  parent: string;
  sortKey: string;
  descending: boolean;
  columnSet: ColumnSetId;
  scatter: ScatterAnalysis | null;
}

export const DEFAULT_SCATTER: Readonly<ScatterAnalysis> = {
  axisX: 'pop.total',
  axisY: 'pop.density',
  logX: true,
  logY: false,
  colourBy: 'state',
  sizeByPopulation: true,
  brush: null,
};

export const DEFAULT_ANALYSIS: Readonly<ExplorerAnalysis> = {
  query: '',
  parent: '',
  sortKey: 'name',
  descending: false,
  columnSet: DEFAULT_COLUMN_SET,
  scatter: null,
};
