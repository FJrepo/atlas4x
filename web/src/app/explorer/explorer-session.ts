import { signal } from '@angular/core';
import type { ExplorerLevel } from '../core/release/explorer-data';
import { DEFAULT_ANALYSIS, type ExplorerAnalysis } from './explorer-analysis';

/** The analysis survives closing the panel and temporarily switching levels. */
export class ExplorerSession {
  readonly level = signal<ExplorerLevel | null>(null);
  readonly analysis = signal<ExplorerAnalysis>(DEFAULT_ANALYSIS);
  private lastLevel: ExplorerLevel = 'municipality';
  private readonly saved = new Map<ExplorerLevel, ExplorerAnalysis>();

  open(level = this.lastLevel): void {
    if (level !== this.lastLevel) {
      const analysis = this.analysis();
      this.remember(level);
      this.analysis.set(this.saved.get(level) ?? { ...DEFAULT_ANALYSIS, query: analysis.query });
    }
    this.level.set(level);
  }

  openRegion(parent: string): void {
    this.open('municipality');
    this.analysis.update((analysis) => ({ ...analysis, parent, query: '', scatter: null }));
  }

  close(): void {
    this.level.set(null);
  }

  restore(level: ExplorerLevel | null, analysis: ExplorerAnalysis): void {
    if (level) {
      this.remember(level);
      this.analysis.set(analysis);
    }
    this.level.set(level);
  }

  reset(): void {
    this.saved.clear();
    this.lastLevel = 'municipality';
    this.analysis.set(DEFAULT_ANALYSIS);
    this.level.set(this.lastLevel);
  }

  private remember(level: ExplorerLevel): void {
    if (level !== this.lastLevel) this.saved.set(this.lastLevel, this.analysis());
    this.lastLevel = level;
  }
}
