import { TestBed } from '@angular/core/testing';
import type { ExplorerTable } from '../core/release/explorer-data';
import { ReleaseState } from '../core/release/release-state';
import { MapScene } from '../map/map-scene';
import { DEFAULT_SCATTER } from './explorer-analysis';
import { explorerRows } from './explorer-rows';
import { ExplorerScatter } from './explorer-scatter';
import { scatterData } from './scatter-data';

it('replaces the upper bound when its default renders after Tab and Select All', () => {
  TestBed.configureTestingModule({
    providers: [
      { provide: ReleaseState, useValue: { release: () => null } },
      { provide: MapScene, useValue: {} },
    ],
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  try {
    const x: ExplorerTable['columns'][number] = {
      id: 'pop.total',
      column: 'pop.total',
      level: 'municipality',
      label: { en: 'Population', de: 'Bevölkerung' },
      unit: 'persons',
      kind: 'extensive',
      method: 'measured',
      aggregation: 'observation',
      sources: [],
      values: [70000, 126562],
    };
    const y = { ...x, id: 'pop.density', values: [25, 61] };
    const rows = explorerRows(
      ['within', 'above'].map((id) => ({ id, name: id, parents: [], tiles: [], labelTile: 0 })),
      new Map(),
    );
    const fixture = TestBed.createComponent(ExplorerScatter);
    const host: HTMLElement = fixture.nativeElement;
    let state = { ...DEFAULT_SCATTER, colourBy: 'none' };
    fixture.componentRef.setInput('columns', [x, y]);
    fixture.componentRef.setInput('plot', { x, y, data: scatterData(rows, x, y, true, false) });
    fixture.componentRef.setInput('state', state);
    fixture.componentInstance.stateChanged.subscribe((change) => {
      state = { ...state, ...change };
      fixture.componentRef.setInput('state', state);
    });
    fixture.detectChanges();
    host.querySelector<HTMLButtonElement>('[aria-controls="scatter-range"]')!.click();
    fixture.detectChanges();
    const [lower, upper] = host.querySelectorAll<HTMLInputElement>('#scatter-range input');

    lower.focus();
    lower.value = '60000';
    lower.dispatchEvent(new Event('input'));
    upper.focus(); // Tab commits the lower bound on blur.
    expect(upper.value).toBe('');
    upper.select();
    fixture.detectChanges(); // The upper default appears before the next keystroke.
    expect(upper.value).toBe('126,562');

    for (const digit of '80000') {
      upper.setRangeText(digit, upper.selectionStart!, upper.selectionEnd!, 'end');
      upper.dispatchEvent(new Event('input'));
    }
    upper.blur();
    fixture.detectChanges();
    expect(state.brush?.[0]).toEqual([60000, 80000]);
    expect(upper.value).toBe('80,000');
    expect(host.querySelector('#scatter-note')?.textContent).toContain('1 selected');
  } finally {
    vi.unstubAllGlobals();
  }
});
