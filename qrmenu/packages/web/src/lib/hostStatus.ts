/**
 * Android host only (Version A): the server phone's battery and IP, pushed as "host.status"
 * on every staff WebSocket. StaffShell shows a warning when the battery is under 20% or the
 * IP changed (spec Section 8). The PC server never sends it, so nothing shows there.
 */
import { useSyncExternalStore } from 'react';
import type { HostStatus } from '@qrmenu/shared';

let current: HostStatus | null = null;
const subscribers = new Set<() => void>();

export function setHostStatus(s: HostStatus | null): void {
  current = s;
  for (const f of subscribers) f();
}

export function useHostStatus(): HostStatus | null {
  return useSyncExternalStore(
    (cb) => {
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },
    () => current,
  );
}
