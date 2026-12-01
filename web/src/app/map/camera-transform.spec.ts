import { CameraTransform } from './camera-transform';
import { FrameViewport } from './frame-viewport';

it('retains the bounded wonder position when the closer zoom still cannot centre it', () => {
  const viewport = new FrameViewport(1000, 600, document.createElement('canvas'));
  try {
    const camera = new CameraTransform(viewport);
    const area = { left: 0, top: 0, right: 800, bottom: 600 };
    const coverage = [0, 0, 500000, 200000] as const;
    camera.setVisibleArea(area, [], false);
    camera.fitBbox(coverage, coverage);
    camera.setView({ x: 250000, y: 100000, zoom: 25 });

    expect(camera.centreWonder([10000, 100000], area, [])).toBe(true);
    expect(camera.getView().zoom).toBeGreaterThan(25);
    expect(camera.screenToWorld(0, 300)[0]).toBeCloseTo(coverage[0]);
    expect(camera.screenToWorld(400, 300)[0]).toBeGreaterThan(10000);
  } finally {
    viewport.destroy();
  }
});
