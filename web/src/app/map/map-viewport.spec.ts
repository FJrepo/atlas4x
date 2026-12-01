import { phoneTourArea, tooltipPosition } from './map-viewport';

describe('phone field note framing', () => {
  const map = { left: 0, top: 96, right: 390, bottom: 446 };
  const note = { left: 8, top: 110, right: 382, bottom: 276 };
  const legend = { left: 8, top: 391, right: 180, bottom: 438 };
  const zoom = { left: 250, top: 392, right: 383, bottom: 438 };

  it('uses the gap between the field note and the higher of the map controls', () => {
    expect(phoneTourArea(map, note, [zoom, legend])).toEqual({ ...map, top: 276, bottom: 391 });
    expect(phoneTourArea(map, note, [])).toEqual({ ...map, top: 276 });
  });

  it('allows the camera to use the workspace when an expanded note fills the gap', () => {
    expect(phoneTourArea(map, { ...note, bottom: 410 }, [legend, zoom])).toEqual(map);
  });
});

describe('map tooltip placement', () => {
  const workspace = { left: 8, top: 60, right: 800, bottom: 600 };

  it('keeps a measured short card beside the pointer near the dock and panel', () => {
    expect(tooltipPosition(640, 510, 136, 60, workspace)).toEqual({ left: 652, top: 525 });
  });

  it('flips either axis independently when the measured card would cross that edge', () => {
    expect(tooltipPosition(640, 510, 170, 60, workspace)).toEqual({ left: 458, top: 525 });
    expect(tooltipPosition(640, 510, 136, 90, workspace)).toEqual({ left: 652, top: 408 });
    expect(tooltipPosition(640, 510, 170, 90, workspace)).toEqual({ left: 458, top: 408 });
  });
});
