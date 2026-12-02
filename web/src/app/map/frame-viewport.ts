import { Container } from 'pixi.js';

/** The fitted frame uses only a translation and a uniform scale. */
export class FrameViewport extends Container {
  private readonly inputListeners = new AbortController();
  private readonly pending: (PointerEvent | WheelEvent)[] = [];
  private minScale = 0;
  private maxScale = Infinity;
  constructor(
    public screenWidth: number,
    public screenHeight: number,
    private readonly canvas: HTMLCanvasElement,
  ) {
    super();
    const active = new Set<number>();
    const options = { signal: this.inputListeners.signal, capture: true };
    canvas.addEventListener(
      'pointerdown',
      (event) => {
        active.add(event.pointerId);
        this.pending.push(new PointerEvent(event.type, event));
      },
      options,
    );
    const record = (event: PointerEvent) => {
      if (!active.has(event.pointerId)) return;
      const previous = this.pending.at(-1);
      if (
        event.type === 'pointermove' &&
        previous instanceof PointerEvent &&
        previous.type === event.type &&
        previous.pointerId === event.pointerId
      )
        this.pending.pop();
      this.pending.push(new PointerEvent(event.type, event));
      if (event.type !== 'pointermove') active.delete(event.pointerId);
    };
    for (const type of ['pointermove', 'pointerup', 'pointercancel'] as const) {
      window.addEventListener(type, record, options);
    }
    canvas.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        this.pending.push(new WheelEvent(event.type, event));
      },
      { ...options, passive: false },
    );
  }

  get hasPendingInput(): boolean {
    return this.pending.length > 0;
  }

  /** Deliver input received during the module download to the normal Pixi gesture handlers. */
  handoff(): void {
    this.inputListeners.abort();
    for (const event of this.pending.splice(0)) this.canvas.dispatchEvent(event);
  }

  stopBuffering(): void {
    this.inputListeners.abort();
    this.pending.length = 0;
  }

  override destroy(options?: Parameters<Container['destroy']>[0]): void {
    this.stopBuffering();
    super.destroy(options);
  }
  get center() {
    return this.toWorld(this.screenWidth / 2, this.screenHeight / 2);
  }
  toScreen(x: number, y: number) {
    return { x: x * this.scale.x + this.x, y: y * this.scale.y + this.y };
  }
  toWorld(x: number, y: number) {
    return { x: (x - this.x) / this.scale.x, y: (y - this.y) / this.scale.y };
  }
  moveCenter(x: number, y: number) {
    this.position.set(
      this.screenWidth / 2 - x * this.scale.x,
      this.screenHeight / 2 - y * this.scale.y,
    );
  }
  setZoom(value: number) {
    this.scale.set(Math.max(this.minScale, Math.min(this.maxScale, value)));
  }
  clampZoom({ minScale, maxScale }: { minScale: number; maxScale: number }) {
    this.minScale = minScale;
    this.maxScale = maxScale;
    this.setZoom(this.scale.x);
  }
  resize(width: number, height: number) {
    this.screenWidth = width;
    this.screenHeight = height;
  }
}
