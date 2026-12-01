export type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
const HALF_HEIGHT = 1 / Math.sqrt(3);

export function random(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4_294_967_296;
  };
}

export function hexPath(context: Context, inset: number): void {
  const r = HALF_HEIGHT - inset;
  context.beginPath();
  for (let k = 0; k < 6; k++) {
    const angle = Math.PI / 6 + (k * Math.PI) / 3;
    const x = r * Math.cos(angle);
    const y = r * Math.sin(angle);
    if (k === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  }
  context.closePath();
}
