import { Container, EventSystem, type PointData } from 'pixi.js';
import { Viewport } from 'pixi-viewport';
import { expect, it } from 'vitest';
import { RADIUS, WIDTH } from '../core/grid/grid';
import { ViewportCamera } from './viewport-camera';

function createCamera(worldWidth = 100, worldHeight = 80) {
  const events = new EventSystem({} as ConstructorParameters<typeof EventSystem>[0]);
  events.domElement = document.createElement('canvas');
  events.mapPositionToPoint = (point: PointData, x: number, y: number) => {
    point.x = x;
    point.y = y;
  };
  const stage = new Container();
  const viewport = new Viewport({ screenWidth: 1000, screenHeight: 800, events, noTicker: true });
  stage.addChild(viewport);
  const camera = new ViewportCamera(viewport);
  const area = { left: 40, top: 80, right: 840, bottom: 720 };
  const world = [0, 0, worldWidth * WIDTH, worldHeight * WIDTH] as const;
  camera.setVisibleArea(area, [], false);
  camera.fitBbox(world, world);
  return { stage, viewport, camera, area };
}

it('holds the overview at fit and keeps the centre reachable on a smaller zoomed axis', () => {
  const { stage, viewport, camera, area } = createCamera(100, 55);
  const fitted = camera.getView();
  camera.setView({ ...fitted, y: -1e9 });
  expect(camera.getView()).toEqual(fitted);

  const zoom = fitted.zoom * 1.15;
  const centreY = -55 / 2;
  camera.setView({ x: -1e9, y: 1e9, zoom });
  expect(viewport.x).toBeCloseTo(area.left);
  expect(viewport.toScreen(0, centreY).y).toBeCloseTo(area.bottom);
  camera.setView({ x: 1e9, y: -1e9, zoom });
  expect(viewport.x + 100 * zoom).toBeCloseTo(area.right);
  expect(viewport.toScreen(0, centreY).y).toBeCloseTo(area.top);
  stage.destroy({ children: true });
});

it('keeps an explicitly framed point in the middle of the open map near the release edge', () => {
  const { stage, viewport, camera, area } = createCamera();
  const point = [98 * WIDTH, 40 * WIDTH] as const;
  const lane = { ...area, left: 400 };
  camera.frame(point, camera.fitZoom, lane);
  viewport.update(16);
  const [x, y] = camera.screenToWorld(620, 400);
  expect(x).toBeCloseTo(point[0]);
  expect(y).toBeCloseTo(point[1]);
  stage.destroy({ children: true });
});

it('animates a near-fit overview into the side workspace and can reverse mid-transition', () => {
  const { stage, viewport, camera, area } = createCamera();
  const original = camera.getView();
  camera.zoomBy(1.01);
  const nearFit = camera.getView();
  const open = { ...area, right: 600 };

  camera.setVisibleArea(open, [], 'animate');
  const openZoom = camera.fitZoom;
  expect(camera.getView()).toEqual(nearFit);
  viewport.update(60);
  expect(camera.getView().zoom).toBeLessThan(nearFit.zoom);
  expect(camera.getView().zoom).toBeGreaterThan(openZoom);

  const interrupted = camera.getView();
  camera.setVisibleArea(area, [], 'animate');
  expect(camera.getView()).toEqual(interrupted);
  viewport.update(200);
  expect(camera.getView()).toEqual(original);

  camera.setVisibleArea(open, [], true);
  expect(camera.getView().zoom).toBe(openZoom);
  const centre = camera.screenToWorld((open.left + open.right) / 2, (open.top + open.bottom) / 2);
  expect(centre[0]).toBeCloseTo(50 * WIDTH);
  expect(centre[1]).toBeCloseTo(40 * WIDTH);
  stage.destroy({ children: true });
});

it('keeps the wheel anchor as the map outgrows the workspace, then limits pan at the edges', () => {
  const { stage, viewport, camera, area } = createCamera(100, 55);
  const world = [0, 0, 100 * WIDTH, 55 * WIDTH] as const;
  const legendTop = 650;
  camera.setVisibleArea(area, [{ ...area, top: legendTop }], false);
  camera.fitBbox(world, world);
  const [clientX, clientY] = [440, 520];
  const before = camera.screenToWorld(clientX, clientY);
  const wheel = () =>
    viewport.plugins.wheel(new WheelEvent('wheel', { deltaY: -140, clientX, clientY }));

  wheel();
  expect(55 * viewport.scale.y).toBeLessThan(area.bottom - area.top);
  wheel();
  viewport.update(16);
  expect(55 * viewport.scale.y).toBeGreaterThan(area.bottom - area.top);
  expect(viewport.y).toBeLessThan(area.bottom);
  const after = camera.screenToWorld(clientX, clientY);
  expect(after[0]).toBeCloseTo(before[0]);
  expect(after[1]).toBeCloseTo(before[1]);

  const anchoredBottom = viewport.y;
  viewport.y -= 50;
  viewport.update(16);
  expect(viewport.y).toBeCloseTo(anchoredBottom);
  viewport.y += 1000;
  viewport.update(16);
  expect(viewport.y - 55 * viewport.scale.y).toBeCloseTo(area.top);
  viewport.y -= 1000;
  viewport.update(16);
  expect(viewport.y).toBeCloseTo(area.bottom);
  stage.destroy({ children: true });
});

it.each([
  { worldWidth: 80, worldHeight: 100, shortAxis: 'x' },
  { worldWidth: 100, worldHeight: 55, shortAxis: 'y' },
])(
  'retains the world point under the wheel cursor until a pan or zoom limit is hit · short $shortAxis axis',
  ({ worldWidth, worldHeight }) => {
    const { stage, viewport, camera, area } = createCamera(worldWidth, worldHeight);
    const [cursorX, cursorY] = [510, 430];
    const before = camera.screenToWorld(cursorX, cursorY);
    const wheel = (deltaY: number, ctrlKey = false) =>
      viewport.plugins.wheel(
        new WheelEvent('wheel', { deltaY, clientX: cursorX, clientY: cursorY, ctrlKey }),
      );
    for (const ctrlKey of [false, false, true]) {
      const zoom = camera.getView().zoom;
      wheel(ctrlKey ? -32 : -80, ctrlKey);
      expect(camera.getView().zoom).toBeGreaterThan(zoom);
      const after = camera.screenToWorld(cursorX, cursorY);
      expect(after[0]).toBeCloseTo(before[0]);
      expect(after[1]).toBeCloseTo(before[1]);
    }

    wheel(3000);
    const view = camera.getView();
    expect(view.zoom).toBeCloseTo(camera.fitZoom);
    wheel(3000);
    const atLimit = camera.getView();
    expect(atLimit.zoom).toBe(view.zoom);
    expect(atLimit.x).toBeCloseTo(view.x);
    expect(atLimit.y).toBeCloseTo(view.y);

    const world = [0, 0, worldWidth * WIDTH, worldHeight * WIDTH] as const;
    camera.fitBbox(world, world);
    const expectCentredIn = ({ left, right, top, bottom }: typeof area) => {
      const centre = camera.screenToWorld((left + right) / 2, (top + bottom) / 2);
      expect(centre[0]).toBeCloseTo((worldWidth * WIDTH) / 2);
      expect(centre[1]).toBeCloseTo((worldHeight * WIDTH) / 2);
    };
    expectCentredIn(area);
    const resized = { ...area, right: 800, bottom: 675 };
    camera.resize(950, 720);
    camera.setVisibleArea(resized, [], true);
    expect(camera.getView().zoom).toBe(camera.fitZoom);
    expectCentredIn(resized);
    stage.destroy({ children: true });
  },
);

it('stops inertia on the clamped axis and keeps the other component of the fling', () => {
  const { stage, viewport, camera, area } = createCamera();
  camera.setView({ x: 50 * WIDTH, y: 40 * WIDTH, zoom: 20 });
  const inertia = viewport.plugins.get('decelerate')!;
  inertia.activate({ x: 1000, y: 1 });
  viewport.update(16);
  expect(viewport.x).toBe(area.left);
  expect(inertia.x).toBe(0);
  expect(inertia.y).toBeGreaterThan(0);
  const y = viewport.y;
  viewport.update(16);
  expect(viewport.x).toBe(area.left);
  expect(viewport.y).toBeGreaterThan(y);
  stage.destroy({ children: true });
});

it('fits centrally clear of the legend and allows half hexes at the workspace pan limits', () => {
  const { stage, camera, area } = createCamera();
  const world = [-WIDTH / 2, -RADIUS, 100 * WIDTH + WIDTH / 2, 80 * WIDTH + RADIUS] as const;
  camera.setVisibleArea(area, [{ ...area, top: 570 }], false);
  camera.setTileBounds({
    left: -0.5,
    right: 100.5,
    top: -80 - RADIUS / WIDTH,
    bottom: RADIUS / WIDTH,
  });
  camera.fitBbox(world, world);
  const fitted = camera.getView();
  expect(camera.screenToWorld(440, 400)[0]).toBeCloseTo(50 * WIDTH);
  expect(camera.screenToWorld(440, 400)[1]).toBeCloseTo(40 * WIDTH);
  expect(camera.screenToWorld(440, 570)[1]).toBeCloseTo(-RADIUS);
  camera.setView({ x: 2e6, y: -2e6, zoom: 20 });
  expect(camera.screenToWorld(area.right, area.bottom)[0]).toBeCloseTo(100 * WIDTH);
  expect(camera.screenToWorld(area.right, area.bottom)[1]).toBeCloseTo(0);
  camera.setView({ x: -2e6, y: 2e6, zoom: 20 });
  expect(camera.screenToWorld(area.left, area.top)[0]).toBeCloseTo(0);
  expect(camera.screenToWorld(area.left, area.top)[1]).toBeCloseTo(80 * WIDTH);
  camera.setView({ ...fitted, zoom: 0.001 });
  expect(camera.getView()).toEqual(fitted);
  stage.destroy({ children: true });
});

it('fits above the dock and limits a zoomed pan at the same bottom edge', () => {
  const { stage, camera, area } = createCamera();
  const world = [0, 0, 100 * WIDTH, 100 * WIDTH] as const;
  const dockTop = 672;
  camera.fitBbox(world, world);
  camera.setVisibleArea({ ...area, bottom: dockTop }, [], true);
  expect(
    camera.screenToWorld((area.left + area.right) / 2, (area.top + dockTop) / 2)[1],
  ).toBeCloseTo(50 * WIDTH);
  expect(camera.screenToWorld(area.left, dockTop)[1]).toBeLessThan(0);

  camera.setView({ x: 50 * WIDTH, y: -1e9, zoom: 20 });
  expect(camera.screenToWorld(area.left, dockTop)[1]).toBeCloseTo(0);
  stage.destroy({ children: true });
});
