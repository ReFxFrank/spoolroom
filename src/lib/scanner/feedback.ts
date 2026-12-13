/**
 * Read feedback: a short beep and a vibration (browser only).
 *
 * iOS: navigator.vibrate doesn't exist, and Web Audio follows the ring/silent switch. We leave
 * navigator.audioSession alone on purpose (setting it to "playback" would interrupt the owner's
 * music), so the overlay's visual flash is the primary signal and these are extras.
 *
 * The AudioContext must be created and resumed inside a user gesture: call unlockAudio() from
 * the Scan tap handler; later beep() calls from the decode loop then work.
 */

export const BEEP_HZ = 1800;
export const BEEP_MS = 90;
export const VIBRATE_MS = 40;

type AudioCtor = typeof AudioContext;

let ctx: AudioContext | null = null;

function audioCtor(): AudioCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/** Call synchronously inside a tap/click handler. Safe to call repeatedly. */
export function unlockAudio(): void {
  const Ctor = audioCtor();
  if (!Ctor) return;
  try {
    if (!ctx || ctx.state === "closed") ctx = new Ctor();
    if (ctx.state !== "running") void ctx.resume().catch(() => undefined);
    // A one-sample silent buffer completes the unlock on older WebKit.
    const buffer = ctx.createBuffer(1, 1, 22050);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    ctx = null;
  }
}

/** Short 1.8 kHz blip with a soft envelope. Silent if audio was never unlocked. */
export function beep(): void {
  if (!ctx || ctx.state !== "running") return;
  try {
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(BEEP_HZ, t);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.25, t + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + BEEP_MS / 1000);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + BEEP_MS / 1000 + 0.02);
  } catch {
    // Audio is a nice-to-have.
  }
}

export function vibrate(): void {
  try {
    navigator.vibrate?.(VIBRATE_MS);
  } catch {
    // Not available (iOS) or blocked without a gesture.
  }
}

/** Beep and vibrate together, for a successful read. */
export function readFeedback(): void {
  beep();
  vibrate();
}
