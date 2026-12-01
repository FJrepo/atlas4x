import { Plugin, Viewport } from 'pixi-viewport';
import { CameraTransform } from './camera-transform';

export { Viewport };
export { mapBounds, mapPoint } from './camera-transform';

export function attachGestures(camera: CameraTransform, viewport: Viewport): void {
  viewport
    .drag({ mouseButtons: 'left' })
    .pinch()
    .wheel({ trackpadPinch: true })
    .decelerate({ friction: 0.88 });
  const bounds = camera.attach(viewport);
  viewport.plugins.add(
    'camera-bounds',
    new (class extends Plugin {
      override move() {
        return bounds.move();
      }
      override down() {
        return bounds.down();
      }
      override wheel() {
        return bounds.wheel();
      }
      override reset() {
        bounds.reset();
      }
      override update(elapsed: number) {
        bounds.update(elapsed);
      }
    })(viewport),
  );
}

export class ViewportCamera extends CameraTransform {
  constructor(viewport: Viewport) {
    super(viewport);
    attachGestures(this, viewport);
  }
}
