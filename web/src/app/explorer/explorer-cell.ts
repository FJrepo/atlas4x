import { Pipe, PipeTransform } from '@angular/core';
import { messageText, type Language } from '../core/i18n/i18n';
import { publishedValue, type ExplorerTable } from '../core/release/explorer-data';

export function categoryLabel(id: string, value: string, terrain: ReadonlyMap<string, string>) {
  return (id === 'terrain.dominant' && terrain.get(value)) || value;
}

@Pipe({ name: 'explorerCell' })
export class ExplorerCell implements PipeTransform {
  // A pure pipe caches each rendered cell until its row, column, or display settings change.
  transform(
    column: ExplorerTable['columns'][number],
    index: number,
    format: (value: number) => string,
    terrain: ReadonlyMap<string, string>,
    language: Language,
  ): { text: string; reason?: string } {
    const value = publishedValue(column, index);
    if (value === null) {
      const code = column.status?.[index] ?? 'unspecified';
      return {
        text: code === 'not_reported' ? messageText('explorerNotReported', language) : '—',
        reason: messageText(`status_${code}`, language),
      };
    }
    if (typeof value === 'number') return { text: format(value) };
    return { text: categoryLabel(column.id, value, terrain) };
  }
}
