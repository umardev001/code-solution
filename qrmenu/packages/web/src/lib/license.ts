/**
 * Trial / license state for the staff banner (GET /license). Loaded once per login and again
 * every 10 minutes; Admin → License calls setLicense() after an activation so the banner
 * goes away at once.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { LicenseStatus } from '@qrmenu/shared';
import { api } from './api';

let current: LicenseStatus | null = null;
let loadedFor: string | null = null;
const subscribers = new Set<() => void>();

export function setLicense(s: LicenseStatus | null): void {
  current = s;
  for (const f of subscribers) f();
}

async function load(token: string): Promise<void> {
  try {
    setLicense(await api.get<LicenseStatus>('/license', { token }));
    loadedFor = token;
  } catch {
    /* banner only: an older server has no /license */
  }
}

export function useLicense(token: string | null): LicenseStatus | null {
  useEffect(() => {
    if (!token) return;
    if (loadedFor !== token) void load(token);
    const h = setInterval(() => load(token), 10 * 60_000);
    return () => clearInterval(h);
  }, [token]);
  return useSyncExternalStore(
    (cb) => {
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },
    () => current,
  );
}
