import { Component, computed, input } from '@angular/core';
import atlas from '../../assets/landmarks/landmarks.json';
import type { LandmarkSprite } from '../map/landmarks/landmark-display';
import type { HexPicture } from './wonder-geography';

const bounds = {
  record: [190, 118],
  featured: [190, 84],
  row: [52, 44],
} as const;

type PictureTier = '64' | '160';

interface PictureFrame {
  frame: { x: number; y: number; w: number; h: number };
  sheet: { width: number; height: number };
  url: string;
}

export function landmarkPictureFrame(sprite: LandmarkSprite, tier: PictureTier): PictureFrame {
  const sheet = atlas.atlases[tier];
  return {
    frame: atlas.sprites[sprite].sizes[tier],
    sheet,
    url: `assets/landmarks/${sheet.image}`,
  };
}

@Component({
  selector: 'app-wonder-picture',
  host: { 'aria-hidden': 'true' },
  template: `
    @if (image(); as image) {
      <span
        class="sprite"
        [class.small]="size() === 'row'"
        [style.background-image]="image.url"
        [style.background-size]="image.backgroundSize"
        [style.background-position]="image.position"
        [style.width]="image.width"
        [style.aspect-ratio]="image.aspectRatio"
      ></span>
    } @else if (shape(); as shape) {
      <svg
        [attr.viewBox]="'0 0 ' + shape.width + ' ' + shape.height"
        [attr.width]="shapeSize()[0]"
        [attr.height]="shapeSize()[1]"
      >
        <path [attr.d]="shape.path" />
      </svg>
    }
  `,
  styles: `
    :host,
    .sprite,
    svg {
      display: block;
    }

    .sprite,
    svg {
      max-inline-size: 100%;
    }

    .sprite {
      background-repeat: no-repeat;
      filter: drop-shadow(0 3px 4px rgb(0 0 0 / 35%));
    }

    .small {
      filter: drop-shadow(0 1px 2px rgb(0 0 0 / 35%));
    }

    svg {
      overflow: visible;
    }

    path {
      fill: color-mix(in srgb, var(--legend-park) 55%, transparent);
      stroke: var(--legend-park);
      stroke-width: 0.9;
      stroke-linejoin: round;
    }
  `,
})
export class WonderPicture {
  readonly sprite = input<LandmarkSprite | null>(null);
  readonly picture = input<PictureFrame | null>(null);
  readonly size = input.required<keyof typeof bounds>();
  readonly shape = input<HexPicture>();

  protected readonly image = computed(() => {
    const size = this.size();
    const sprite = this.sprite();
    const picture =
      this.picture() ?? (sprite && landmarkPictureFrame(sprite, size === 'row' ? '64' : '160'));
    if (!picture) return null;
    const [width, height] = bounds[size];
    const { frame, sheet, url } = picture;
    const aspectRatio = frame.w / frame.h;
    // A percentage offset is relative to the difference between the frame and scaled sheet.
    return {
      url: `url("${url}")`,
      backgroundSize: `${(100 * sheet.width) / frame.w}% ${(100 * sheet.height) / frame.h}%`,
      position: `${(100 * frame.x) / (sheet.width - frame.w)}% ${(100 * frame.y) / (sheet.height - frame.h)}%`,
      width: `min(${width}px, calc(var(--wonder-picture-max-height, ${height}px) * ${aspectRatio}))`,
      aspectRatio,
    };
  });

  protected readonly shapeSize = computed(() => {
    const shape = this.shape();
    if (!shape) return [0, 0];
    const [width, height] = bounds[this.size()];
    const scale = Math.min(width / shape.width, height / shape.height, height / 34);
    return [shape.width * scale, shape.height * scale];
  });
}
