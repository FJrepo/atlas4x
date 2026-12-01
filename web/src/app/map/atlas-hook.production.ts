import type { Signal } from '@angular/core';

export function publishAtlasHook(
  _canvas: () => HTMLElement,
  _selection: Signal<string | null>,
): void {}
