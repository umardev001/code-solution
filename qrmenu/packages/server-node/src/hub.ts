/**
 * WebSocket hub: role channels for staff, session channels for customers,
 * and a public channel for menu.updated (spec Section 7, "Channels").
 */
import type { WebSocket } from 'ws';
import { EVENT_ROLES, channelForRole, channelForSession, PUBLIC_CHANNEL, type EventType, type Role } from '@qrmenu/shared';
import type { Clock } from './clock.js';

export interface HubClient {
  ws: WebSocket;
  kind: 'staff' | 'customer' | 'public';
  role: Role | null;
  userId: string | null;
  sessionId: string | null;
  deviceId: string | null;
  channels: Set<string>;
  alive: boolean;
  /** token expiry; the socket is closed once it passes */
  exp: number | null;
}

export interface EmitOptions {
  /** also deliver to customers on this session's channel */
  sessionId?: string | null;
  /** what customers receive instead of the staff payload (e.g. PublicOrder) */
  customerData?: unknown;
}

export class Hub {
  readonly clients = new Set<HubClient>();
  private seq = 0;

  constructor(private readonly clock: Clock) {}

  get currentSeq(): number {
    return this.seq;
  }

  add(client: HubClient): void {
    this.clients.add(client);
  }

  remove(client: HubClient): void {
    this.clients.delete(client);
  }

  static channelsFor(kind: HubClient['kind'], role: Role | null, sessionId: string | null): Set<string> {
    const ch = new Set<string>([PUBLIC_CHANNEL]);
    if (kind === 'staff' && role) ch.add(channelForRole(role));
    if (kind === 'customer' && sessionId) ch.add(channelForSession(sessionId));
    return ch;
  }

  emit(type: EventType, data: unknown, opts: EmitOptions = {}): number {
    const seq = ++this.seq;
    const at = this.clock.now();
    const staffFrame = JSON.stringify({ type, seq, at, data });
    const roleChannels = new Set(EVENT_ROLES[type].map(channelForRole));
    const sessionChannel = opts.sessionId ? channelForSession(opts.sessionId) : null;
    const isPublic = type === 'menu.updated';
    let customerFrame: string | null = null;

    for (const c of this.clients) {
      if (c.ws.readyState !== 1) continue;
      let deliver: 'staff' | 'customer' | null = null;
      if (isPublic) deliver = c.kind === 'staff' ? 'staff' : 'customer';
      else if (c.kind === 'staff' && [...c.channels].some((ch) => roleChannels.has(ch))) deliver = 'staff';
      else if (c.kind === 'customer' && sessionChannel && c.channels.has(sessionChannel)) deliver = 'customer';
      if (!deliver) continue;
      if (deliver === 'customer') {
        customerFrame ??= JSON.stringify({ type, seq, at, data: opts.customerData ?? data });
        c.ws.send(customerFrame);
      } else {
        c.ws.send(staffFrame);
      }
    }
    return seq;
  }

  /** Ping every client; drop the ones that did not answer the last ping or whose token expired. */
  heartbeat(): void {
    const now = this.clock.now();
    for (const c of this.clients) {
      if (!c.alive || (c.exp !== null && c.exp <= now)) {
        c.ws.terminate();
        this.clients.delete(c);
        continue;
      }
      c.alive = false;
      try {
        c.ws.ping();
      } catch {
        /* socket already gone */
      }
    }
  }

  /** Table merged: customer phones of the old session now listen on the session it was merged into. */
  moveSession(fromSessionId: string, toSessionId: string): number {
    let n = 0;
    for (const c of this.clients) {
      if (c.kind !== 'customer' || c.sessionId !== fromSessionId) continue;
      c.sessionId = toSessionId;
      c.channels = Hub.channelsFor('customer', null, toSessionId);
      n++;
    }
    return n;
  }

  onlineDeviceIds(): Set<string> {
    const s = new Set<string>();
    for (const c of this.clients) if (c.deviceId) s.add(c.deviceId);
    return s;
  }

  closeAll(): void {
    for (const c of this.clients) c.ws.terminate();
    this.clients.clear();
  }
}
