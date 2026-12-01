/** Synthesize a quiet, rising hum within a user gesture. Returns a way to cut it short. */
export function playHum(
  AudioContext: typeof globalThis.AudioContext | undefined,
  seconds: number,
): (() => void) | undefined {
  if (!AudioContext) return;
  let context: AudioContext | undefined;
  const stop = () => {
    if (context && context.state !== 'closed') void context.close().catch(() => {});
  };
  try {
    context = new AudioContext();
    const oscillator = context.createOscillator();
    const volume = context.createGain();
    const start = context.currentTime;
    const end = start + seconds;
    oscillator.type = 'triangle';
    oscillator.frequency.setValueAtTime(85, start);
    oscillator.frequency.exponentialRampToValueAtTime(140, end);
    volume.gain.setValueAtTime(0, start);
    volume.gain.linearRampToValueAtTime(0.025, end - 0.05);
    volume.gain.linearRampToValueAtTime(0, end);
    oscillator.connect(volume);
    volume.connect(context.destination);
    oscillator.onended = stop;
    oscillator.start(start);
    oscillator.stop(end);
    if (context.state === 'suspended') void context.resume().catch(stop);
    return stop;
  } catch {
    // Web Audio may be unavailable even when the browser exposes the API.
    stop();
    return undefined;
  }
}
