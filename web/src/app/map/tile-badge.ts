import { Component, ElementRef, afterRenderEffect, input, viewChild } from '@angular/core';
import { cellKey, type TileArt } from './terrain-art';
import { ART_ASSET_DIR, loadArtManifest } from './terrain-art-atlas';

const TIER = 128;
const HEIGHT = Math.ceil((2 * TIER) / Math.sqrt(3));

async function loadCells(art: TileArt, document: Document) {
  const manifest = await loadArtManifest(document.baseURI);
  return Promise.all(
    [art.base, art.trees, art.settlement].flatMap((cell) => {
      if (cell === null) return [];
      const { group, tiers } = manifest.cells[cellKey(cell)];
      const rect = tiers[TIER];
      if (!rect) return [];
      const page = manifest.groups[group][TIER].pages[rect[0]];
      const image = document.createElement('img');
      image.src = new URL(ART_ASSET_DIR + page.image, document.baseURI).href;
      return [image.decode().then(() => ({ image, rect }))];
    }),
  );
}

@Component({
  selector: 'app-tile-badge',
  host: { 'aria-hidden': 'true' },
  template: `
    <span class="tile-badge-rim">
      <span class="tile-badge-fill" [style.background]="fill()">
        @if (art()?.base != null) {
          <canvas #canvas [width]="width" [height]="height"></canvas>
        }
        <ng-content />
      </span>
    </span>
  `,
  styles: `
    :host {
      flex: none;
      inline-size: var(--tile-badge-width, 3.25rem);
      block-size: var(--tile-badge-height, 3.75rem);
    }

    .tile-badge-rim {
      display: grid;
      place-items: center;
      inline-size: 100%;
      block-size: 100%;
      background: var(--tile-badge-rim, var(--accent));
      clip-path: var(--tile-hex);
    }

    .tile-badge-fill {
      display: grid;
      place-items: center;
      inline-size: calc(100% - var(--tile-badge-rim-width, 4px));
      block-size: calc(100% - var(--tile-badge-rim-height, 4.6px));
      clip-path: var(--tile-hex);
    }

    canvas {
      display: block;
      inline-size: 100%;
      block-size: 100%;
    }

    @media (max-width: 640px) {
      :host {
        inline-size: var(--tile-badge-width, 2.75rem);
        block-size: var(--tile-badge-height, 3.18rem);
      }
    }
  `,
})
export class TileBadge {
  readonly fill = input.required<string>();
  readonly art = input<TileArt>();
  protected readonly width = TIER;
  protected readonly height = HEIGHT;
  private readonly canvas = viewChild<ElementRef<HTMLCanvasElement>>('canvas');

  constructor() {
    afterRenderEffect({
      write: (onCleanup) => {
        const canvas = this.canvas()?.nativeElement;
        const art = this.art();
        if (!canvas || art?.base == null) return;
        const context = canvas.getContext('2d');
        if (!context) return;
        context.clearRect(0, 0, TIER, HEIGHT);
        let current = true;
        onCleanup(() => (current = false));
        void loadCells(art, canvas.ownerDocument)
          .then((cells) => {
            if (!current) return;
            for (const { image, rect } of cells) {
              const [, x, y, width, height, left, top] = rect;
              context.drawImage(image, x, y, width, height, left, top, width, height);
            }
          })
          .catch(() => {
            // The terrain fill remains visible if the atlas is unavailable.
          });
      },
    });
  }
}
