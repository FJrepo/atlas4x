import { describe, expect, it } from 'vitest';
import { DEFAULT_ANALYSIS, DEFAULT_SCATTER, type ExplorerAnalysis } from './explorer-analysis';
import { ExplorerSession } from './explorer-session';

describe('the Explorer session', () => {
  it('keeps the level and complete analysis when the Explorer closes', () => {
    const explorer = new ExplorerSession();
    explorer.open('district');
    const district: ExplorerAnalysis = {
      ...DEFAULT_ANALYSIS,
      columnSet: 'all',
      query: 'Graz',
      parent: 'AT:state:2026:6',
      sortKey: 'pop.total',
      descending: true,
    };
    explorer.analysis.set(district);
    explorer.close();
    expect(explorer.level()).toBeNull();
    explorer.open();
    expect(explorer.level()).toBe('district');
    expect(explorer.analysis()).toEqual(district);
  });

  it('remembers municipality scatter through a switch and clears every level on reset', () => {
    const explorer = new ExplorerSession();
    const analysis: ExplorerAnalysis = {
      ...DEFAULT_ANALYSIS,
      scatter: {
        ...DEFAULT_SCATTER,
        axisX: 'gdp.total',
        logY: true,
        brush: [
          [1, 2],
          [3, 4],
        ],
      },
    };
    explorer.restore('municipality', analysis);
    explorer.open('district');
    explorer.close();
    explorer.open('municipality');
    expect(explorer.analysis()).toEqual(analysis);
    explorer.open('district');
    explorer.reset();
    expect(explorer.level()).toBe('municipality');
    expect(explorer.analysis()).toEqual(DEFAULT_ANALYSIS);
  });
});

it('opens a region directly at municipality level and clears filters from the last visit', () => {
  const explorer = new ExplorerSession();
  explorer.restore('municipality', {
    ...DEFAULT_ANALYSIS,
    query: 'Graz',
    parent: 'AT:state:2026:6',
    scatter: DEFAULT_SCATTER,
  });
  explorer.open('district');
  explorer.openRegion('AT:state:2026:7');
  expect(explorer.level()).toBe('municipality');
  expect(explorer.analysis()).toEqual({ ...DEFAULT_ANALYSIS, parent: 'AT:state:2026:7' });
});
