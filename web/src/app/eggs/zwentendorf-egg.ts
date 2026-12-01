import { DOCUMENT } from '@angular/common';
import {
  Component,
  DestroyRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
  viewChild,
  type ElementRef,
} from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import { MapViewport } from '../map/map-viewport';
import { zwentendorfCopy } from './zwentendorf-copy';
import { playHum } from './zwentendorf-hum';

const RAMP_MS = 2800;
const TRIP_MS = 3000;
const DESIGN_MW = 692;
const SOUND_PREFERENCE = 'atlas4x.sound-muted';
type Phase = 'idle' | 'running' | 'tripped' | 'reduced';

@Component({
  selector: 'app-zwentendorf-egg',
  templateUrl: './zwentendorf-egg.html',
  styleUrl: './zwentendorf-egg.scss',
})
export class ZwentendorfEgg {
  readonly tile = input.required<number>();
  private readonly window = inject(DOCUMENT).defaultView!;
  private readonly map = inject(MapViewport);
  private readonly injector = inject(Injector);
  private readonly slip = viewChild<ElementRef<HTMLElement>>('slip');
  protected readonly i18n = inject(I18n);
  protected readonly copy = computed(() => zwentendorfCopy[this.i18n.language()]);
  protected readonly phase = signal<Phase>('idle');
  protected readonly muted = signal(this.readMute());
  protected readonly power = signal(0);
  private frame: number | undefined;
  private pulseTile: number | undefined;
  private stopHum?: () => void;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopRun());
  }

  protected start(): void {
    if (this.phase() !== 'idle') return;
    const motion = this.window.matchMedia('(prefers-reduced-motion: reduce)');
    if (motion.matches) {
      this.reveal(true);
      return;
    }
    this.phase.set('running');
    if (!this.muted()) this.stopHum = playHum(this.window.AudioContext, TRIP_MS / 1000);
    const tile = this.tile();
    this.pulseTile = tile;
    const start = this.window.performance.now();
    const tick = (now: number) => {
      const elapsed = Math.max(0, now - start);
      if (motion.matches || elapsed >= TRIP_MS) {
        this.reveal(motion.matches);
        return;
      }
      this.power.set(Math.round(Math.min(elapsed / RAMP_MS, 1) * DESIGN_MW));
      const wave = (1 - Math.cos((2 * Math.PI * elapsed) / 900)) / 2;
      this.map.renderer?.setSelectionPulse(tile, 0.12 + 0.48 * wave);
      this.frame = this.window.requestAnimationFrame(tick);
    };
    this.frame = this.window.requestAnimationFrame(tick);
  }

  protected setMuted(muted: boolean): void {
    this.muted.set(muted);
    if (muted) this.stopSound();
    try {
      this.window.sessionStorage.setItem(SOUND_PREFERENCE, muted ? '1' : '0');
    } catch {
      // The control still works when storage is blocked.
    }
  }

  private readMute(): boolean {
    try {
      return this.window.sessionStorage.getItem(SOUND_PREFERENCE) === '1';
    } catch {
      return false;
    }
  }

  private reveal(reducedMotion: boolean): void {
    this.stopRun();
    this.phase.set(reducedMotion ? 'reduced' : 'tripped');
    afterNextRender(
      () => this.slip()?.nativeElement.scrollIntoView?.({ block: 'nearest', behavior: 'instant' }),
      { injector: this.injector },
    );
  }

  private stopSound(): void {
    this.stopHum?.();
    this.stopHum = undefined;
  }

  private stopRun(): void {
    if (this.frame !== undefined) this.window.cancelAnimationFrame(this.frame);
    if (this.pulseTile !== undefined) this.map.renderer?.setSelectionPulse(this.pulseTile, 0);
    this.frame = this.pulseTile = undefined;
    this.stopSound();
  }
}
