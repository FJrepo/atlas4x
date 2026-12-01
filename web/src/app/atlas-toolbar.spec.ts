import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import { AtlasToolbar } from './atlas-toolbar';
import { MapViewport } from './map/map-viewport';
import { MapScene } from './map/map-scene';
import { ReleaseState } from './core/release/release-state';
import { I18n } from './core/i18n/i18n';

describe('opening the Views sheet', () => {
  it('reveals only the selected view on phones, including after a viewport change', async () => {
    const phone = signal(true);
    TestBed.configureTestingModule({
      providers: [
        { provide: MapViewport, useValue: { phoneControls: phone } },
        ...[MapScene, ReleaseState, I18n].map((provide) => ({ provide, useValue: {} })),
      ],
    }).overrideComponent(AtlasToolbar, {
      set: {
        template: `
      <div #menu (toggle)="revealActiveView($event, menu)">
        <button aria-pressed="false">Terrain</button>
        <button aria-pressed="true">Population density</button>
      </div>`,
      },
    });
    await TestBed.compileComponents();
    const fixture = TestBed.createComponent(AtlasToolbar);
    fixture.detectChanges();
    const menu: HTMLElement = fixture.nativeElement.querySelector('div');
    const [other, selected] = Array.from(menu.querySelectorAll('button'));
    other.scrollIntoView = vi.fn();
    selected.scrollIntoView = vi.fn();
    const toggle = (newState: string) =>
      menu.dispatchEvent(Object.assign(new Event('toggle'), { newState }));
    toggle('open');
    expect(selected.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    toggle('closed');
    phone.set(false);
    toggle('open');
    expect(selected.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(other.scrollIntoView).not.toHaveBeenCalled();
  });
});
