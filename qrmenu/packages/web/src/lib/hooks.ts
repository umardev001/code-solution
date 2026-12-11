import { useCallback, useEffect, useRef, useState } from 'react';

/** Current time, refreshed every `ms` (kitchen timers). */
export function useNow(ms = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Short-lived message ("Order sent!"). */
export function useToast(ms = 3500) {
  const [msg, setMsg] = useState<{ text: string; kind: 'ok' | 'error' } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const show = useCallback(
    (text: string, kind: 'ok' | 'error' = 'ok') => {
      clearTimeout(timer.current);
      setMsg({ text, kind });
      timer.current = setTimeout(() => setMsg(null), ms);
    },
    [ms],
  );
  return { toast: msg, show, clear: () => setMsg(null) };
}

/** State persisted in localStorage. */
export function useStored<T>(key: string, initial: T): [T, (v: T | ((old: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (v: T | ((old: T) => T)) => {
      setValue((old) => {
        const next = typeof v === 'function' ? (v as (o: T) => T)(old) : v;
        localStorage.setItem(key, JSON.stringify(next));
        return next;
      });
    },
    [key],
  );
  return [value, set];
}

/** Keep the screen on where the browser allows it (HTTPS / staff app); silently ignored otherwise. */
export function useWakeLock(enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    type WakeLockSentinel = { release: () => Promise<void> };
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<WakeLockSentinel> } };
    let lock: WakeLockSentinel | null = null;
    const get = () => nav.wakeLock?.request('screen').then((l) => (lock = l)).catch(() => undefined);
    get();
    const onVis = () => document.visibilityState === 'visible' && get();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      lock?.release().catch(() => undefined);
    };
  }, [enabled]);
}
