/**
 * WebSocket /ws with automatic reconnect every 2-5 seconds (spec Section 7).
 * After a reconnect, `onResync(sinceMs)` is called so the screen can fetch what it
 * missed (GET /orders?since=...), so no order is lost when the WiFi drops.
 */
import { useEffect, useRef, useState } from 'react';
import type { HostStatus, ServerEvent } from '@qrmenu/shared';
import { setHostStatus } from './hostStatus';

export type LiveStatus = 'connecting' | 'online' | 'offline';

export interface LiveOptions {
  /** query for /ws, or null to stay disconnected */
  query: Record<string, string> | null;
  onEvent: (e: ServerEvent) => void;
  onResync?: (sinceMs: number) => void;
  onError?: (code: string) => void;
}

export function useLive({ query, onEvent, onResync, onError }: LiveOptions): LiveStatus {
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const handlers = useRef({ onEvent, onResync, onError });
  handlers.current = { onEvent, onResync, onError };
  const key = query ? new URLSearchParams(query).toString() : null;

  useEffect(() => {
    if (key === null) return;
    let ws: WebSocket | null = null;
    let stopped = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    let lastAt = 0;
    let connectedBefore = false;
    let fatal = false;

    const connect = () => {
      setStatus('connecting');
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${location.host}/ws${key ? '?' + key : ''}`);
      ws.onopen = () => {
        pingTimer = setInterval(() => ws?.readyState === 1 && ws.send('{"type":"ping"}'), 20_000);
      };
      ws.onmessage = (msg) => {
        let m: { type: string; seq?: number; at?: number; server_time?: number; code?: string };
        try {
          m = JSON.parse(String(msg.data));
        } catch {
          return;
        }
        if (m.type === 'hello') {
          setStatus('online');
          if (connectedBefore && lastAt) handlers.current.onResync?.(lastAt);
          connectedBefore = true;
          lastAt = Math.max(lastAt, m.server_time ?? 0);
          return;
        }
        if (m.type === 'error') {
          fatal = true;
          handlers.current.onError?.(m.code ?? 'UNAUTHORIZED');
          return;
        }
        if (m.type === 'pong') return;
        if (m.type === 'host.status') {
          setHostStatus((m as unknown as { data: HostStatus }).data);
          return;
        }
        if (typeof m.at === 'number') lastAt = Math.max(lastAt, m.at);
        handlers.current.onEvent(m as unknown as ServerEvent);
      };
      ws.onclose = () => {
        clearInterval(pingTimer);
        if (stopped) return;
        setStatus('offline');
        if (fatal) return;
        retryTimer = setTimeout(connect, 2000 + Math.random() * 3000);
      };
    };
    connect();

    // phones put tabs to sleep: reconnect at once when the page comes back
    const onVisible = () => {
      if (document.visibilityState === 'visible' && ws && ws.readyState > 1 && !fatal) {
        clearTimeout(retryTimer);
        connect();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      clearInterval(pingTimer);
      document.removeEventListener('visibilitychange', onVisible);
      ws?.close();
    };
  }, [key]);

  return status;
}
