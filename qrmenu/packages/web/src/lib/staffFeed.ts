/**
 * Live data for staff screens: orders (+ tables + calls) loaded once, then kept up to
 * date by WebSocket events. After a reconnect, GET /orders?since=<last event time>
 * fetches what was missed (spec Section 7), so the kitchen never loses an order.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Call, Order, ServerEvent, Table } from '@qrmenu/shared';
import { api, deviceId } from './api';
import { useAuth } from './auth';
import { useLive, type LiveStatus } from './live';

export interface StaffFeedOptions {
  /** statuses to load at start, e.g. "new,preparing,ready" */
  statuses: string;
  tables?: boolean;
  calls?: boolean;
  deviceName?: string;
  onEvent?: (e: ServerEvent) => void;
}

export interface StaffFeed {
  live: LiveStatus;
  orders: Order[];
  tables: Table[];
  calls: Call[];
  loading: boolean;
  reload: () => Promise<void>;
  upsertOrder: (o: Order) => void;
  setTables: React.Dispatch<React.SetStateAction<Table[]>>;
  setCalls: React.Dispatch<React.SetStateAction<Call[]>>;
}

function upsert<T extends { id: string }>(list: T[], item: T, newerThan?: (a: T, b: T) => boolean): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i === -1) return [...list, item];
  if (newerThan && !newerThan(item, list[i])) return list;
  const next = list.slice();
  next[i] = item;
  return next;
}

const newerOrder = (a: Order, b: Order) => a.updated_at >= b.updated_at;

export function useStaffFeed(opts: StaffFeedOptions): StaffFeed {
  const { session, logout } = useAuth();
  const token = session?.token ?? null;
  const [orders, setOrders] = useState<Order[]>([]);
  const [tables, setTables] = useState<Table[]>([]);
  const [calls, setCalls] = useState<Call[]>([]);
  const [loading, setLoading] = useState(true);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const reload = useCallback(async () => {
    if (!token) return;
    const o = optsRef.current;
    const [ord, tab, cal] = await Promise.all([
      api.get<{ orders: Order[] }>(`/orders?status=${o.statuses}&limit=500`, { token }),
      o.tables ? api.get<{ tables: Table[] }>('/tables', { token }) : Promise.resolve(null),
      o.calls ? api.get<{ calls: Call[] }>('/calls', { token }) : Promise.resolve(null),
    ]);
    setOrders(ord.orders);
    if (tab) setTables(tab.tables);
    if (cal) setCalls(cal.calls);
    setLoading(false);
  }, [token]);

  useEffect(() => {
    reload().catch(() => setLoading(false));
  }, [reload]);

  const upsertOrder = useCallback((o: Order) => setOrders((list) => upsert(list, o, newerOrder)), []);

  const live = useLive({
    query: token ? { token, device_id: deviceId(), device_name: opts.deviceName ?? '' } : null,
    onEvent: (e) => {
      switch (e.type) {
        case 'order.created':
        case 'order.updated':
        case 'order.cancelled': {
          const o = e.data as Order;
          setOrders((list) => upsert(list, o, newerOrder));
          break;
        }
        case 'table.updated':
          setTables((list) => upsert(list, e.data as Table));
          break;
        case 'call.created':
        case 'call.updated':
          setCalls((list) => upsert(list, e.data as Call));
          break;
      }
      optsRef.current.onEvent?.(e);
    },
    onResync: async (since) => {
      if (!token) return;
      try {
        const r = await api.get<{ orders: Order[] }>(`/orders?since=${since}&limit=500`, { token });
        setOrders((list) => r.orders.reduce((acc, o) => upsert(acc, o, newerOrder), list));
        const o = optsRef.current;
        if (o.tables) setTables((await api.get<{ tables: Table[] }>('/tables', { token })).tables);
        if (o.calls) setCalls((await api.get<{ calls: Call[] }>('/calls', { token })).calls);
      } catch {
        /* next reconnect will try again */
      }
    },
    onError: (code) => {
      if (code === 'UNAUTHORIZED' || code === 'TOKEN_EXPIRED') logout();
    },
  });

  return { live, orders, tables, calls, loading, reload, upsertOrder, setTables, setCalls };
}

/** "Table 5", "Takeaway" or "Delivery" (with the customer's name when the counter typed one). */
export function orderPlace(o: Order, t: (k: 'common.table' | 'kitchen.takeaway' | 'ticket.delivery') => string): string {
  if (o.table_label) return `${t('common.table')} ${o.table_label}`;
  const kind = o.type === 'delivery' ? t('ticket.delivery') : t('kitchen.takeaway');
  return o.customer_name ? `${kind} · ${o.customer_name}` : kind;
}
