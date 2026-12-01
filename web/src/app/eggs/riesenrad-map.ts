import { Component, computed, effect, ElementRef, inject, signal, viewChild } from '@angular/core';
import { center, vertices, WIDTH, type Point } from '../core/grid/grid';
import { I18n } from '../core/i18n/i18n';
import { ReleaseState } from '../core/release/release-state';
import { coveredLabel } from '../map/label-coverage';
import { MapViewport } from '../map/map-viewport';
import { RIESENRAD_ID } from './riesenrad-id';
import { RiesenradEggState } from './riesenrad-egg-state';

const MARKER_SPACING = 18;
const MARKER_OFFSETS: Point[] = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, -1],
  [0, 1],
  [1, -1],
  [-1, -1],
  [1, 1],
  [-1, 1],
];
const offsetStyle = (pixels: number) => `calc(50% + ${pixels}px)`;

@Component({
  selector: 'app-riesenrad-map',
  host: { 'aria-hidden': 'true' },
  template: `
    @if (projection(); as project) {
      <svg class="viewshed" focusable="false">
        <svg x="50%" y="50%" overflow="visible">
          <path
            [attr.d]="outline()"
            [attr.transform]="project.transform"
            vector-effect="non-scaling-stroke"
          />
          @for (mark of positions(); track $index) {
            @if (mark.offset !== mark.anchor) {
              <line
                [attr.x1]="mark.anchor[0]"
                [attr.y1]="mark.anchor[1]"
                [attr.x2]="mark.offset[0]"
                [attr.y2]="mark.offset[1]"
              />
            }
          }
        </svg>
      </svg>
      @for (mark of positions(); track $index) {
        <span
          class="mark"
          [class.peak]="mark.peak"
          [style.left]="offsetStyle(mark.offset[0])"
          [style.top]="offsetStyle(mark.offset[1])"
        >
          {{ mark.number }}
        </span>
      }
      @if (wheel(); as site) {
        @let anchor = project.offset([site.x, site.y]);
        <span
          #caption
          class="wheel"
          [class.below]="captionSide() === 'below'"
          [style.visibility]="captionSide() ? 'visible' : 'hidden'"
          [style.left]="offsetStyle(anchor[0])"
          [style.top]="offsetStyle(anchor[1])"
          >{{ wheelName() }}</span
        >
      }
    }
  `,
  styleUrl: './riesenrad-map.scss',
})
export class RiesenradMap {
  protected readonly offsetStyle = offsetStyle;
  protected readonly map = inject(MapViewport);
  private readonly i18n = inject(I18n);
  private readonly release = inject(ReleaseState).release;
  private readonly egg = inject(RiesenradEggState);
  private readonly result = computed(() => {
    const state = this.egg.state();
    return typeof state === 'object' ? state : null;
  });
  private readonly landmark = computed(() =>
    this.release()?.wonders?.find(({ id }) => id === RIESENRAD_ID),
  );
  protected readonly wheel = computed(() => this.landmark()?.sites[0]);
  private readonly caption = viewChild<ElementRef<HTMLElement>>('caption');
  private readonly captionSize = signal<Point>([0, 0]);
  constructor() {
    effect((onCleanup) => {
      const caption = this.caption()?.nativeElement;
      if (!caption) return;
      const resize = new ResizeObserver(() =>
        this.captionSize.set([caption.offsetWidth, caption.offsetHeight]),
      );
      resize.observe(caption);
      onCleanup(() => resize.disconnect());
    });
  }

  protected readonly captionSide = computed(() => {
    const site = this.wheel(),
      release = this.release(),
      zoom = this.map.view()?.zoom;
    const [width, height] = this.captionSize();
    if (!site || !release || !zoom || !width) return;
    const scale = WIDTH / zoom;
    const half = (width * scale) / 2;
    for (const side of ['above', 'below'] as const) {
      const south = side === 'above' ? site.y + 3 * scale : site.y - (height + 3) * scale;
      if (
        coveredLabel(
          [site.x - half, south, site.x + half, south + height * scale],
          release.tiles,
          release.fogTiles,
        )
      )
        return side;
    }
    return undefined;
  });
  protected readonly wheelName = computed(() => {
    const name = this.landmark()?.name;
    return name ? this.i18n.label(name) : '';
  });
  protected readonly outline = computed(() => {
    const tiles = this.release()?.tiles;
    const result = this.result();
    const wheel = this.wheel();
    if (!tiles || !result || !wheel) return '';
    return result.tiles
      .map((tile) => {
        const points = vertices(tiles.q[tile], tiles.r[tile]);
        return 'M' + points.map(([x, y]) => `${x - wheel.x},${wheel.y - y}`).join('L') + 'Z';
      })
      .join('');
  });
  private readonly markers = computed(() => {
    const tiles = this.release()?.tiles;
    const result = this.result();
    if (!tiles || !result) return [];
    return [
      ...result.places.map(({ point }, index) => ({ point, number: index + 1, peak: false })),
      ...result.highPoints.map(({ tile }, index) => ({
        point: center(tiles.q[tile], tiles.r[tile]),
        number: index + 1,
        peak: true,
      })),
    ];
  });
  protected readonly projection = computed(() => {
    const view = this.map.view();
    const wheel = this.wheel();
    if (!view || !wheel || !this.result()) return;
    const scale = view.zoom / WIDTH;
    const x = (wheel.x - view.x) * scale;
    const y = (view.y - wheel.y) * scale;
    return {
      transform: `translate(${x} ${y}) scale(${scale})`,
      offset: ([x, y]: Point): Point => [(x - view.x) * scale, (view.y - y) * scale],
    };
  });
  protected readonly positions = computed(() => {
    const project = this.projection();
    if (!project) return [];
    const placed: { offset: Point; anchor: Point; number: number; peak: boolean }[] = [];
    for (const { point, number, peak } of this.markers()) {
      const anchor = project.offset(point);
      const [x, y] = anchor;
      const candidates = [
        anchor,
        ...[MARKER_SPACING, 2 * MARKER_SPACING].flatMap((radius) =>
          MARKER_OFFSETS.slice(1).map(([dx, dy]): Point => [x + radius * dx, y + radius * dy]),
        ),
      ];
      const offset =
        candidates.find(([left, top]) =>
          placed.every(
            ({ offset: [otherX, otherY] }) =>
              Math.hypot(otherX - left, otherY - top) >= MARKER_SPACING,
          ),
        ) ?? anchor;
      placed.push({ offset, anchor, number, peak });
    }
    return placed;
  });
}
