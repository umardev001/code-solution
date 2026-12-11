/** Beep made with Web Audio (no sound file to download) + vibration on phones. */
let ctx: AudioContext | null = null;

export function audioReady(): boolean {
  return !!ctx && ctx.state === 'running';
}

/** Must be called from a click/tap once (browser autoplay rule). */
export async function unlockAudio(): Promise<boolean> {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx ??= new AC();
    await ctx.resume();
    return ctx.state === 'running';
  } catch {
    return false;
  }
}

export function beep(kind: 'order' | 'call' | 'ready' = 'order'): void {
  if (!ctx || ctx.state !== 'running') return;
  const notes = kind === 'order' ? [880, 1175, 1568] : kind === 'call' ? [988, 740, 988, 740] : [660, 880];
  const start = ctx.currentTime;
  notes.forEach((f, i) => {
    const osc = ctx!.createOscillator();
    const gain = ctx!.createGain();
    osc.type = 'sine';
    osc.frequency.value = f;
    const t = start + i * 0.16;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.5, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
    osc.connect(gain).connect(ctx!.destination);
    osc.start(t);
    osc.stop(t + 0.16);
  });
}

export function vibrate(pattern: number | number[] = [200, 100, 200]): void {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* not supported */
  }
}
