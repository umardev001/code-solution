/**
 * Real-time events over WebSocket `/ws` (spec Section 7).
 *
 * Connect:
 *   staff:    /ws?token=<staff token>&device_id=<id>&device_name=<name>
 *   customer: /ws?session_token=<session token>
 *   anyone:   /ws                     (only menu.updated)
 *
 * Server -> client frames are JSON: `{ type, seq, at, data }`. The first frame is
 * `{ type: "hello", ... }`. Clients send `{ "type": "ping" }` and get `{ "type": "pong" }`.
 * On reconnect (every 2-5 s), staff screens call `GET /orders?since=<last at>` to catch up.
 */
import type { Role } from './permissions.js';
import type { Bill, Call, HostStatus, Order, Printer, PublicOrder, Session, Table } from './schemas.js';

export const EVENT_TYPES = [
  'order.created',
  'order.updated',
  'order.cancelled',
  'call.created',
  'call.updated',
  'table.updated',
  'session.updated',
  'bill.updated',
  'menu.updated',
  'printer.status',
  'host.status',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** Which roles receive which event (customers get order events only on their own session channel). */
export const EVENT_ROLES: Record<EventType, readonly Role[]> = {
  'order.created': ['owner', 'manager', 'cashier', 'waiter', 'kitchen'],
  'order.updated': ['owner', 'manager', 'cashier', 'waiter', 'kitchen'],
  'order.cancelled': ['owner', 'manager', 'cashier', 'waiter', 'kitchen'],
  'call.created': ['owner', 'manager', 'cashier', 'waiter'],
  'call.updated': ['owner', 'manager', 'cashier', 'waiter'],
  'table.updated': ['owner', 'manager', 'cashier', 'waiter'],
  'session.updated': ['owner', 'manager', 'cashier', 'waiter'],
  'bill.updated': ['owner', 'manager', 'cashier', 'waiter'],
  'menu.updated': ['owner', 'manager', 'cashier', 'waiter', 'kitchen'],
  'printer.status': ['owner', 'cashier'],
  'host.status': ['owner', 'manager', 'cashier', 'waiter', 'kitchen'],
};

export const channelForRole = (role: Role) => `role:${role}`;
export const channelForSession = (sessionId: string) => `session:${sessionId}`;
export const PUBLIC_CHANNEL = 'public';

export interface MenuUpdatedData {
  reason: 'availability' | 'menu' | 'settings';
  item_id?: string;
  available?: boolean;
  version: string;
}

export interface EventDataMap {
  'order.created': Order | PublicOrder;
  'order.updated': Order | PublicOrder;
  'order.cancelled': Order | PublicOrder;
  'call.created': Call;
  'call.updated': Call;
  'table.updated': Table;
  'session.updated': Session;
  'bill.updated': Bill;
  'menu.updated': MenuUpdatedData;
  /** printer went offline / came back / queue changed (cashier alert) */
  'printer.status': Printer;
  /**
   * Android host only (Version A, spec Section 8): the server phone's battery and IP.
   * Sent when it changes and right after "hello" to every staff screen; the PC server never sends it.
   */
  'host.status': HostStatus;
}

export interface ServerEvent<T extends EventType = EventType> {
  type: T;
  seq: number;
  at: number;
  data: EventDataMap[T];
}

export interface HelloFrame {
  type: 'hello';
  server_time: number;
  seq: number;
  kind: 'staff' | 'customer' | 'public';
  role: Role | null;
  session_id: string | null;
  channels: string[];
}

export type ServerFrame = ServerEvent | HelloFrame | { type: 'pong'; server_time: number } | { type: 'error'; code: string; message: string };
