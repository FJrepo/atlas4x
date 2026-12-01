import { DOCUMENT } from '@angular/common';
import { Injectable, computed, inject, signal } from '@angular/core';
import {
  ISO_ART_DIR,
  ISO_ART_MANIFEST,
  isIsoManifest,
  isoSprite,
  isoSpriteStyle,
  type IsoManifest,
} from '../iso-art/iso-art';

@Injectable({ providedIn: 'root' })
export class CityIsoArt {
  private readonly document = inject(DOCUMENT);
  private readonly atlas = signal<IsoManifest | null>(null);
  private request?: Promise<void>;

  load(): void {
    this.request ??= fetch(new URL(ISO_ART_DIR + ISO_ART_MANIFEST, this.document.baseURI))
      .then(async (response) => (response.ok ? (response.json() as Promise<unknown>) : null))
      .then((manifest) => {
        if (isIsoManifest(manifest)) this.atlas.set(manifest);
      })
      .catch(() => {
        this.request = undefined;
      });
  }

  style(figure: string, height: number): Record<string, string> | null {
    const manifest = this.atlas();
    if (!manifest) return null;
    const dpr = this.document.defaultView?.devicePixelRatio ?? 1;
    const layer = figure === 'occupation-other' ? 'neutral' : 'colour';
    const sprite = isoSprite(manifest, figure, layer, height, dpr);
    return sprite ? isoSpriteStyle(sprite) : null;
  }

  readonly styles = computed(() => this.stylesAt(24));
  readonly attainmentStyles = computed(() => this.stylesAt(33));

  private stylesAt(height: number): ReadonlyMap<string, Record<string, string>> {
    const manifest = this.atlas();
    const styles = new Map<string, Record<string, string>>();
    if (manifest) {
      for (const figure of Object.keys(manifest.figures)) {
        const style = this.style(figure, height);
        if (style) styles.set(figure, style);
      }
    }
    return styles;
  }
}
