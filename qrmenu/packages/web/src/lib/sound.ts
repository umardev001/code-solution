/**
 * Beep made with Web Audio (no sound file to download) + vibration on phones.
 * Inside the Staff app (Android APK) the page talks to Android through window.QRMenuNative:
 * real vibration, a system notification when the screen is off, and sound without a first tap.
 */
let ctx: AudioContext | null = null;

interface NativeBridge {
  vibrate(patternJson: string): void;
  notify(title: string, body: string): void;
  changeServer?(): void;
  appVersion?(): string;
  /** Android host app: save a downloaded file (backup, CSV) and offer to share it; returns where it went */
  saveFile?(name: string, mime: string, base64: string): string;
  /** Android host app: paired Bluetooth devices as JSON [{ name, address }] */
  bluetoothPrinters?(): string;
}

/** The Staff app's Android bridge, or null in a normal browser. */
export function nativeApp(): NativeBridge | null {
  return typeof window !== 'undefined' ? ((window as unknown as { QRMenuNative?: NativeBridge }).QRMenuNative ?? null) : null;
}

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
    const native = nativeApp();
    if (native) native.vibrate(JSON.stringify(Array.isArray(pattern) ? pattern : [pattern]));
    else navigator.vibrate?.(pattern);
  } catch {
    /* not supported */
  }
}

/** System notification (Staff app only: browsers allow it only on HTTPS). */
export function notify(title: string, body: string): void {
  try {
    nativeApp()?.notify(title, body);
  } catch {
    /* not supported */
  }
}

/** In the Staff app the WebView allows sound without a tap: switch it on by itself. */
export async function autoUnlockAudio(): Promise<boolean> {
  return nativeApp() ? unlockAudio() : audioReady();
}
