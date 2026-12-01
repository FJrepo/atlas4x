import { Container } from 'pixi.js';
import type { TextureSource } from 'pixi.js';
import type { PixiTerrainArt, TerrainArtStatus } from './pixi-terrain-art';
import { ART_MIN_ZOOM, ART_PREFETCH_ZOOM } from './terrain-detail';

type Tiles = Parameters<PixiTerrainArt['setTiles']>;
type Detail = Parameters<PixiTerrainArt['setDetail']>;

/** The overview needs the draw order of these layers, but neither their meshes nor atlases. */
export class TerrainArtLayer extends Container {
  readonly settlements = new Container({ zIndex: 3.25, eventMode: 'none' });
  implementation?: PixiTerrainArt;
  private tiles?: Tiles;
  private hasLakePatches = false;
  private detail?: Detail;
  private enabled = false;
  fogArt = true;
  private pending = false;
  private failed = false;

  constructor(
    private readonly changed: () => void,
    private readonly upload: (source: TextureSource) => void,
    private readonly report: (error: unknown) => void,
  ) {
    super({ eventMode: 'none' });
  }

  setTiles(...tiles: Tiles): void {
    this.tiles = tiles;
    this.hasLakePatches = !!tiles[4]?.size;
    this.detail = undefined;
    this.implementation?.setTiles(...tiles);
  }

  setDetail(...detail: Detail): void {
    this.detail = detail;
    this.implementation?.setDetail(...detail);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.implementation?.setEnabled(enabled);
  }

  /** Legacy editions also use the art's lake patches when placing labels at fit zoom. */
  readyForFrame(zoom: number, submitted: boolean): boolean {
    const required = this.hasLakePatches || (this.enabled && zoom > ART_MIN_ZOOM);
    if (
      !this.implementation &&
      this.tiles &&
      !this.failed &&
      (required || (submitted && this.enabled && zoom >= ART_PREFETCH_ZOOM))
    ) {
      if (!this.pending) this.load();
      // A direct close link needs its initial art. An existing map can keep panning
      // and zooming its tiles while the additional layer loads.
      return submitted || !required;
    }
    return true;
  }

  private load(): void {
    this.pending = true;
    void import('./pixi-terrain-art')
      .then(({ PixiTerrainArt }) => {
        if (this.destroyed) return;
        const art = new PixiTerrainArt(this.changed, this.upload);
        this.implementation = this.addChild(art);
        this.settlements.addChild(art.settlements);
        art.fogArt = this.fogArt;
        if (this.tiles) art.setTiles(...this.tiles);
        if (this.detail) art.setDetail(...this.detail);
        art.setEnabled(this.enabled);
        this.changed();
      })
      .catch((error: unknown) => {
        if (this.destroyed) return;
        this.failed = true;
        this.report(error);
        this.changed();
      });
  }

  get status(): TerrainArtStatus {
    return (
      this.implementation?.status ?? {
        source: 'none',
        tiers: { ground: null, relief: null, trees: null, settlements: null },
        failed: this.failed,
        textureBytes: 0,
        blankFrames: 0,
        swaps: 0,
      }
    );
  }
}
