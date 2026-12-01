import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Language } from '../core/i18n/i18n';
import type { ExplorerTable } from '../core/release/explorer-data';
import { ExplorerCell } from './explorer-cell';

@Component({
  imports: [ExplorerCell],
  template: `
    @let cell = column | explorerCell: index() : format : terrain : language();
    {{ cell.text }} {{ cell.reason }} {{ selected() }}
  `,
})
class CellHost {
  readonly column: ExplorerTable['columns'][number] = {
    id: 'pop.total',
    column: 'pop.total',
    level: 'municipality',
    label: { en: 'Population', de: 'Bevölkerung' },
    unit: 'persons',
    kind: 'extensive',
    method: 'measured',
    aggregation: 'observation',
    sources: [],
    values: [0, 1],
    status: { 1: 'not_reported' },
  };
  readonly index = signal(0);
  readonly language = signal<Language>('en');
  readonly selected = signal(false);
  readonly terrain = new Map<string, string>();
  readonly format = vi.fn(String);
}

test('reuses formatted cells on selection changes and refreshes recycled rows and translations', () => {
  const fixture = TestBed.createComponent(CellHost);
  const host = fixture.componentInstance;
  fixture.detectChanges();
  expect(fixture.nativeElement.textContent.trim()).toMatch(/^0\s+false$/);
  host.selected.set(true);
  fixture.detectChanges();
  expect(host.format).toHaveBeenCalledExactlyOnceWith(0);
  host.index.set(1);
  fixture.detectChanges();
  expect(fixture.nativeElement.textContent.trim()).toBe('n/r Not reported true');
  host.language.set('de');
  fixture.detectChanges();
  expect(fixture.nativeElement.textContent.trim()).toBe('n. g. Nicht gemeldet true');
});
