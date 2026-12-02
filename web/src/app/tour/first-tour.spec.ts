import { describe, expect, it } from 'vitest';
import { signal } from '@angular/core';
import { center, WIDTH } from '../core/grid/grid';
import type { Release } from '../core/release/release';
import { RIESENRAD_ID } from '../eggs/riesenrad-id';
import { FirstTour } from './first-tour';
import { FIRST_TOUR, tourEntry } from './tour-entry';

describe('field note entry', () => {
  const url = (query = '') => new URL('https://atlas.example/' + query);
  it('honours both local decisions and the legacy hint', () => {
    for (const decision of ['dismissed', 'done'])
      expect(tourEntry(url(), (key) => (key === FIRST_TOUR ? decision : null)).open).toBe(false);
    expect(tourEntry(url(), (key) => (key.endsWith('startHintDismissed') ? '1' : null)).open).toBe(
      false,
    );
    expect(tourEntry(url('?lang=de'), () => null).open).toBe(true);
  });
  it('handles blocked storage and gives explicit destinations precedence over presentation', () => {
    const denied = () => {
      throw new Error('blocked');
    };
    expect(tourEntry(url(), denied).open).toBe(true);
    expect(tourEntry(url('?demo&release=at'), () => 'done')).toEqual({ demo: true, open: true });
    for (const query of [
      '?demo&city=place',
      '?view=1,2,3',
      '?tile=634_649',
      '?lens=population',
      '?release=at',
    ]) {
      expect(tourEntry(url(query), denied)).toEqual({ demo: false, open: false });
    }
  });
  it('ignores tracking parameters while preserving map destinations', () => {
    const tracking = 'utm_source=x&utm_campaign=y&fbclid=z&gclid=w&ref=v';
    expect(tourEntry(url(`?demo&${tracking}`), () => 'done')).toEqual({ demo: true, open: true });
    expect(tourEntry(url(`?${tracking}`), () => null)).toEqual({ demo: false, open: true });
    expect(tourEntry(url(`?demo&tile=634_649&${tracking}`), () => null)).toEqual({
      demo: false,
      open: false,
    });
  });
});

describe('field note station bounds', () => {
  const [tileX, tileY] = center(634, 649);
  const site = { tile: 0, x: tileX + 3300, y: tileY - 500 };
  const release = signal<Release | null>({
    tiles: { q: [634], r: [649] },
    wonders: [{ id: RIESENRAD_ID, sites: [site] }],
  } as unknown as Release);
  const tour = new FirstTour(window, release, false);

  it('frames the population field around its grid centre', () => {
    expect(tour.stationBounds(2, 0)).toEqual([
      tileX - 4.5 * WIDTH,
      tileY - 1.75 * WIDTH,
      tileX + 4.5 * WIDTH,
      tileY + 1.75 * WIDTH,
    ]);
  });

  it('frames the published wheel site with space above the foot of the sprite', () => {
    const [west, south, east, north] = tour.stationBounds(4, 0)!;
    expect((west + east) / 2).toBe(site.x);
    expect(north - site.y).toBeGreaterThan(site.y - south);
  });
});
