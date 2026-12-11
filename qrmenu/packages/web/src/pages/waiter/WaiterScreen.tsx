/**
 * Waiter / cashier floor screen: table map, alerts (calls, approvals, ready food),
 * table detail (approve, reject, served, cancel, free the table) and manual orders.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  canCancel,
  lineTotal,
  lineUnitPrice,
  pickLang,
  type Call,
  type Item,
  type Order,
  type PublicMenu,
  type Table,
  type TableMoveResponse,
} from '@qrmenu/shared';
import { api, randomId } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { useNow, useToast } from '../../lib/hooks';
import { audioReady, autoUnlockAudio, beep, notify, unlockAudio, vibrate } from '../../lib/sound';
import { orderPlace, useStaffFeed } from '../../lib/staffFeed';
import { StaffShell } from '../../components/StaffShell';
import { Badge, Button, cx, Empty, Icon, Money, Select, Sheet, Spinner, Stepper, Textarea, Toast } from '../../components/ui';
import { ItemSheet, type CartLine } from '../customer/CustomerMenu';

type Tab = 'tables' | 'alerts';

const STATUS_COLOR: Record<string, 'amber' | 'blue' | 'orange' | 'green' | 'stone' | 'red'> = {
  pending_approval: 'amber',
  new: 'blue',
  preparing: 'orange',
  ready: 'green',
  served: 'stone',
  rejected: 'red',
  cancelled: 'red',
};

export function WaiterScreen() {
  const { t } = useI18n();
  const { session, can } = useAuth();
  const token = session!.token;
  const { toast, show } = useToast();
  const [tab, setTab] = useState<Tab>('tables');
  const [openTable, setOpenTable] = useState<string | null>(null);
  const [composer, setComposer] = useState<{ tableId: string | null } | null>(null);
  const [soundOn, setSoundOn] = useState(audioReady());
  // Staff app: sound works without the first tap
  useEffect(() => {
    void autoUnlockAudio().then(setSoundOn);
  }, []);

  const feed = useStaffFeed({
    statuses: 'pending_approval,new,preparing,ready,served',
    tables: true,
    calls: true,
    deviceName: `${session?.user.name ?? 'Staff'} (${session?.user.role ?? ''})`,
    onEvent: (e) => {
      if (e.type === 'call.created') {
        beep('call');
        vibrate();
        const c = e.data as Call;
        notify(`${t('common.table')} ${c.table_label}`, t(`call.${c.type}` as TKey));
      } else if (e.type === 'order.created' && (e.data as Order).status === 'pending_approval') {
        beep('order');
        vibrate();
        notify(`${t('common.table')} ${(e.data as Order).table_label ?? ''}`, t('common.order'));
      } else if (e.type === 'order.updated' && (e.data as Order).status === 'ready') {
        beep('ready');
        vibrate([150]);
        notify(`${t('common.table')} ${(e.data as Order).table_label ?? ''}`, t('status.ready'));
      }
    },
  });

  const openCalls = feed.calls.filter((c) => c.status === 'open');
  const pending = feed.orders.filter((o) => o.status === 'pending_approval');
  const ready = feed.orders.filter((o) => o.status === 'ready');
  const alertCount = openCalls.length + pending.length + ready.length;

  const act = async (fn: () => Promise<unknown>, okText?: string) => {
    try {
      const r = (await fn()) as { order?: Order; call?: Call; table?: Table } | undefined;
      if (r?.order) feed.upsertOrder(r.order);
      if (r?.call) feed.setCalls((l) => l.map((c) => (c.id === r.call!.id ? r.call! : c)));
      if (r?.table) feed.setTables((l) => l.map((x) => (x.id === r.table!.id ? r.table! : x)));
      if (okText) show(okText);
      return true;
    } catch (e) {
      show(errorText(t, e), 'error');
      return false;
    }
  };

  const actions: OrderActions = {
    approve: (o) => act(() => api.post(`/orders/${o.id}/approve`, undefined, { token })),
    reject: (o, reason) => act(() => api.post(`/orders/${o.id}/reject`, { reason }, { token })),
    served: (o) => act(() => api.patch(`/orders/${o.id}/status`, { status: 'served' }, { token })),
    cancel: (o, reason) => act(() => api.post(`/orders/${o.id}/cancel`, { reason }, { token })),
    cancelItem: (o, itemId, reason) => act(() => api.post(`/orders/${o.id}/items/${itemId}/cancel`, { reason }, { token }), t('kds.itemCancelled')),
    callDone: (c) => act(() => api.post(`/calls/${c.id}/done`, undefined, { token })),
  };

  const areas = useMemo(() => {
    const m = new Map<string, Table[]>();
    for (const tb of [...feed.tables].sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label, undefined, { numeric: true }))) {
      const key = tb.area || '—';
      m.set(key, [...(m.get(key) ?? []), tb]);
    }
    return [...m.entries()];
  }, [feed.tables]);

  const sessionTotal = (tb: Table) =>
    feed.orders.filter((o) => o.session_id && o.session_id === tb.current_session_id && o.status !== 'rejected' && o.status !== 'cancelled').reduce((s, o) => s + o.total, 0);

  const table = feed.tables.find((x) => x.id === openTable) ?? null;

  return (
    <StaffShell
      title={t('waiter.tables')}
      live={feed.live}
      actions={
        <>
          {!soundOn && (
            <button onClick={async () => setSoundOn(await unlockAudio())} className="animate-pulse rounded-xl bg-amber-400 px-3 py-1.5 text-sm font-medium text-stone-900">
              <Icon name="mute" />
            </button>
          )}
          {can('orders.create') && (
            <Button size="sm" onClick={() => setComposer({ tableId: null })}>
              <Icon name="plus" className="h-4 w-4" />
              <span className="hidden sm:inline">{t('waiter.newOrder')}</span>
            </Button>
          )}
        </>
      }
    >
      <Toast toast={toast} />
      <div className="sticky top-[56px] z-20 flex gap-2 bg-stone-100 px-4 pb-2 pt-3">
        {(['tables', 'alerts'] as const).map((k) => (
          <button key={k} onClick={() => setTab(k)} className={cx('flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium', tab === k ? 'bg-stone-900 text-white' : 'bg-white text-stone-700 ring-1 ring-stone-200')}>
            <Icon name={k === 'tables' ? 'grid' : 'bell'} className="h-4 w-4" />
            {t(k === 'tables' ? 'waiter.tables' : 'waiter.alerts')}
            {k === 'alerts' && alertCount > 0 && <span className="font-num rounded-full bg-red-600 px-2 text-xs text-white">{alertCount}</span>}
          </button>
        ))}
      </div>

      {feed.loading ? (
        <div className="flex justify-center p-20">
          <Spinner className="h-8 w-8" />
        </div>
      ) : tab === 'tables' ? (
        <div className="p-4 pt-2">
          <Legend />
          {areas.map(([area, list]) => (
            <section key={area} className="mb-5">
              <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-stone-500">{area}</h3>
              <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-6">
                {list.map((tb) => {
                  const state = tb.attention ? 'attention' : tb.status === 'bill_printed' ? 'bill' : tb.status === 'occupied' ? 'occupied' : 'free';
                  return (
                    <button
                      key={tb.id}
                      onClick={() => setOpenTable(tb.id)}
                      className={cx(
                        'relative flex aspect-square flex-col items-center justify-center rounded-2xl p-2 shadow-sm transition active:scale-95',
                        state === 'free' && 'bg-white text-stone-700 ring-1 ring-stone-200',
                        state === 'occupied' && 'bg-brand-600 text-white',
                        state === 'bill' && 'bg-violet-600 text-white',
                        state === 'attention' && 'animate-pulse bg-red-600 text-white',
                      )}
                    >
                      <span className="font-num text-3xl font-bold">{tb.label}</span>
                      {tb.status !== 'free' && (
                        <span className="text-xs opacity-90">
                          <Money paisa={sessionTotal(tb)} />
                        </span>
                      )}
                      {(tb.open_calls > 0 || tb.pending_approval > 0) && (
                        <span className="absolute end-2 top-2 flex gap-1">
                          {tb.open_calls > 0 && <Icon name="bell" className="h-4 w-4" />}
                          {tb.pending_approval > 0 && <Icon name="clock" className="h-4 w-4" />}
                        </span>
                      )}
                      {tb.active_orders > 0 && <span className="font-num absolute bottom-1.5 end-2 text-xs opacity-80">{tb.active_orders}</span>}
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <Alerts calls={openCalls} pending={pending} ready={ready} actions={actions} onOpenTable={setOpenTable} />
      )}

      {table && (
        <TableSheet
          table={table}
          orders={feed.orders.filter((o) => o.session_id && o.session_id === table.current_session_id)}
          calls={openCalls.filter((c) => c.table_id === table.id)}
          actions={actions}
          onClose={() => setOpenTable(null)}
          onNewOrder={() => setComposer({ tableId: table.id })}
          tables={feed.tables}
          onMoved={(r, kind) => {
            show(t(kind === 'transfer' ? 'move.moved' : 'move.merged', { from: r.from_table.label, to: r.to_table.label }));
            feed.setTables((l) => l.map((x) => (x.id === r.from_table.id ? r.from_table : x.id === r.to_table.id ? r.to_table : x)));
            setOpenTable(r.to_table.id);
            void feed.reload();
          }}
          onCloseSession={async () => {
            const ok = await act(() => api.post(`/sessions/${table.current_session_id}/close`, undefined, { token }), t('waiter.tableFreed'));
            if (ok) setOpenTable(null);
          }}
        />
      )}

      {composer && (
        <OrderComposer
          tables={feed.tables}
          initialTable={composer.tableId}
          onClose={() => setComposer(null)}
          onSent={(o) => {
            feed.upsertOrder(o);
            show(t('waiter.orderSent'));
            setComposer(null);
          }}
        />
      )}
    </StaffShell>
  );
}

interface OrderActions {
  approve: (o: Order) => Promise<boolean>;
  reject: (o: Order, reason: string) => Promise<boolean>;
  served: (o: Order) => Promise<boolean>;
  cancel: (o: Order, reason: string) => Promise<boolean>;
  cancelItem: (o: Order, itemId: string, reason: string) => Promise<boolean>;
  callDone: (c: Call) => Promise<boolean>;
}

function Legend() {
  const { t } = useI18n();
  const items = [
    ['bg-white ring-1 ring-stone-300', 'waiter.free'],
    ['bg-brand-600', 'waiter.occupied'],
    ['bg-red-600', 'waiter.attention'],
    ['bg-violet-600', 'waiter.bill'],
  ] as const;
  return (
    <div className="mb-3 flex flex-wrap gap-3 text-xs text-stone-600">
      {items.map(([c, k]) => (
        <span key={k} className="flex items-center gap-1.5">
          <span className={cx('h-3 w-3 rounded', c)} />
          {t(k)}
        </span>
      ))}
    </div>
  );
}

function ago(now: number, at: number, t: (k: TKey) => string) {
  return `${Math.max(0, Math.floor((now - at) / 60_000))} ${t('common.minutes')}`;
}

function Alerts({ calls, pending, ready, actions, onOpenTable }: { calls: Call[]; pending: Order[]; ready: Order[]; actions: OrderActions; onOpenTable: (id: string) => void }) {
  const { t } = useI18n();
  const now = useNow(15_000);
  const [rejecting, setRejecting] = useState<Order | null>(null);
  if (!calls.length && !pending.length && !ready.length) return <div className="p-4"><Empty>{t('waiter.noAlerts')}</Empty></div>;
  const callIcon = { waiter: 'user', water: 'water', bill: 'receipt' } as const;
  return (
    <div className="grid gap-5 p-4 pt-2 lg:grid-cols-3">
      <section>
        <h3 className="mb-2 font-semibold">{t('waiter.calls')}</h3>
        <div className="grid gap-2">
          {calls.map((c) => (
            <div key={c.id} className="flex items-center gap-3 rounded-2xl bg-white p-3 shadow-sm ring-1 ring-red-200">
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-red-100 text-red-700">
                <Icon name={callIcon[c.type]} />
              </span>
              <button className="min-w-0 flex-1 text-start" onClick={() => onOpenTable(c.table_id)}>
                <div className="font-semibold">
                  {t('common.table')} <span className="font-num">{c.table_label}</span>
                </div>
                <div className="text-sm text-stone-500">
                  {t(`call.${c.type}` as TKey)} · {ago(now, c.created_at, t)}
                </div>
              </button>
              <Button size="sm" variant="success" onClick={() => actions.callDone(c)}>
                {t('waiter.done')}
              </Button>
            </div>
          ))}
          {!calls.length && <p className="text-sm text-stone-500">—</p>}
        </div>
      </section>
      <section>
        <h3 className="mb-2 font-semibold">{t('waiter.pending')}</h3>
        <div className="grid gap-2">
          {pending.map((o) => (
            <OrderBox key={o.id} order={o} compact>
              <div className="flex gap-2">
                <Button size="sm" variant="success" className="flex-1" onClick={() => actions.approve(o)}>
                  {t('waiter.approve')}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setRejecting(o)}>
                  {t('waiter.reject')}
                </Button>
              </div>
            </OrderBox>
          ))}
          {!pending.length && <p className="text-sm text-stone-500">—</p>}
        </div>
      </section>
      <section>
        <h3 className="mb-2 font-semibold">{t('waiter.readyToServe')}</h3>
        <div className="grid gap-2">
          {ready.map((o) => (
            <OrderBox key={o.id} order={o} compact>
              <Button size="sm" variant="success" className="w-full" onClick={() => actions.served(o)}>
                <Icon name="check" /> {t('waiter.served')}
              </Button>
            </OrderBox>
          ))}
          {!ready.length && <p className="text-sm text-stone-500">—</p>}
        </div>
      </section>
      <ReasonSheet
        open={!!rejecting}
        title={t('waiter.rejectReason')}
        onClose={() => setRejecting(null)}
        onSubmit={async (r) => {
          if (rejecting && (await actions.reject(rejecting, r))) setRejecting(null);
        }}
      />
    </div>
  );
}

function OrderBox({ order: o, children, compact, onCancelItem }: { order: Order; children?: React.ReactNode; compact?: boolean; onCancelItem?: (item: Order['items'][number]) => void }) {
  const { t, lang } = useI18n();
  const now = useNow(30_000);
  return (
    <div className={cx('rounded-2xl bg-white p-3 shadow-sm ring-1 ring-stone-200', (o.status === 'cancelled' || o.status === 'rejected') && 'opacity-60')}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <div className="font-semibold">
          <span className="font-num">#{o.day_no}</span> · {orderPlace(o, t)}
          {o.is_addon && (
            <Badge color="violet" className="ms-1">
              ADD-ON
            </Badge>
          )}
        </div>
        <Badge color={STATUS_COLOR[o.status]}>{t(`status.${o.status}` as TKey)}</Badge>
      </div>
      <ul className="text-sm">
        {o.items.map((li) => (
          <li key={li.id} className={cx('flex justify-between gap-2', li.cancelled && 'text-stone-400 line-through')}>
            <span>
              <span className="font-num">{li.qty}×</span> {pickLang(li.name_en, li.name_ur, lang)}
              {li.variant && <span className="text-stone-500"> · {pickLang(li.variant.name_en, li.variant.name_ur, lang)}</span>}
              {li.addons.length > 0 && <span className="text-stone-500"> + {li.addons.map((a) => pickLang(a.name_en, a.name_ur, lang)).join(', ')}</span>}
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {!compact && <Money paisa={li.line_total} />}
              {onCancelItem && !li.cancelled && o.items.filter((x) => !x.cancelled).length > 1 && (
                <button onClick={() => onCancelItem(li)} className="rounded px-1.5 text-red-600 hover:bg-red-50" title={t('kds.cancelItem')} aria-label={t('kds.cancelItem')}>
                  ×
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {o.note && <div className="mt-1 rounded bg-amber-50 px-2 text-sm text-amber-900">{o.note}</div>}
      {o.cancel_reason && <div className="mt-1 text-sm text-red-700">{o.cancel_reason}</div>}
      <div className="mt-1 flex justify-between text-xs text-stone-500">
        <span>
          {o.source === 'qr' ? 'QR' : (o.created_by_name ?? o.source)} · {ago(now, o.created_at, t)}
        </span>
        <Money paisa={o.total} className="font-semibold text-stone-800" />
      </div>
      {children && <div className="mt-2">{children}</div>}
    </div>
  );
}

function TableSheet({
  table,
  orders,
  calls,
  actions,
  onClose,
  onNewOrder,
  onCloseSession,
  tables,
  onMoved,
}: {
  tables: Table[];
  onMoved: (r: TableMoveResponse, kind: 'transfer' | 'merge') => void;
  table: Table;
  orders: Order[];
  calls: Call[];
  actions: OrderActions;
  onClose: () => void;
  onNewOrder: () => void;
  onCloseSession: () => void;
}) {
  const { t } = useI18n();
  const { session, can } = useAuth();
  const [reason, setReason] = useState<{ order: Order; kind: 'reject' | 'cancel' | 'item'; item?: Order['items'][number] } | null>(null);
  const { lang } = useI18n();
  const [move, setMove] = useState<'transfer' | 'merge' | null>(null);
  const sorted = [...orders].sort((a, b) => a.created_at - b.created_at);
  const live = orders.filter((o) => o.status !== 'rejected' && o.status !== 'cancelled');
  const total = live.reduce((s, o) => s + o.total, 0);
  const active = orders.filter((o) => ['pending_approval', 'new', 'preparing', 'ready'].includes(o.status)).length;
  return (
    <Sheet
      open
      onClose={onClose}
      wide
      title={
        <span>
          {t('common.table')} <span className="font-num">{table.label}</span>
          {table.session && <span className="font-num ms-2 text-sm font-normal text-stone-500">#{table.session.session_code}</span>}
        </span>
      }
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <div className="me-auto">
            <div className="text-xs text-stone-500">{t('waiter.sessionTotal')}</div>
            <Money paisa={total} className="text-lg font-semibold" />
          </div>
          {can('tables.transfer') && table.current_session_id && (
            <>
              <Button variant="secondary" onClick={() => setMove('transfer')} aria-label={t('move.transfer')} title={t('move.transfer')}>
                ⇄ <span className="hidden sm:inline">{t('move.transfer')}</span>
              </Button>
              {table.status === 'occupied' && (
                <Button variant="secondary" onClick={() => setMove('merge')} aria-label={t('move.merge')} title={t('move.merge')}>
                  ⊕ <span className="hidden sm:inline">{t('move.merge')}</span>
                </Button>
              )}
            </>
          )}
          {can('orders.create') && (
            <Button variant="secondary" onClick={onNewOrder}>
              <Icon name="plus" /> {t('waiter.newOrder')}
            </Button>
          )}
          {can('sessions.close') && table.current_session_id && (
            <Button variant="dark" disabled={active > 0} onClick={onCloseSession} title={active > 0 ? t('waiter.closeBlocked') : ''}>
              {t('waiter.closeTable')}
            </Button>
          )}
        </div>
      }
    >
      {calls.map((c) => (
        <div key={c.id} className="mb-3 flex items-center justify-between rounded-xl bg-red-50 p-3 ring-1 ring-red-200">
          <span className="font-medium text-red-800">
            <Icon name="bell" className="me-2 inline h-4 w-4" />
            {t(`call.${c.type}` as TKey)}
          </span>
          <Button size="sm" variant="success" onClick={() => actions.callDone(c)}>
            {t('waiter.done')}
          </Button>
        </div>
      ))}
      {sorted.length === 0 ? (
        <Empty>{t('waiter.emptyTable')}</Empty>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {sorted.map((o) => (
            <OrderBox
              key={o.id}
              order={o}
              onCancelItem={session && can('orders.cancel') && canCancel(session.user.role, o.status) ? (item) => setReason({ order: o, kind: 'item', item }) : undefined}
            >
              <div className="flex flex-wrap gap-2">
                {o.status === 'pending_approval' && can('orders.approve') && (
                  <>
                    <Button size="sm" variant="success" className="flex-1" onClick={() => actions.approve(o)}>
                      {t('waiter.approve')}
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => setReason({ order: o, kind: 'reject' })}>
                      {t('waiter.reject')}
                    </Button>
                  </>
                )}
                {o.status === 'ready' && can('orders.serve') && (
                  <Button size="sm" variant="success" className="flex-1" onClick={() => actions.served(o)}>
                    <Icon name="check" /> {t('waiter.served')}
                  </Button>
                )}
                {session && can('orders.cancel') && canCancel(session.user.role, o.status) && (
                  <Button size="sm" variant="dangerGhost" onClick={() => setReason({ order: o, kind: 'cancel' })}>
                    {t('waiter.cancelOrder')}
                  </Button>
                )}
              </div>
            </OrderBox>
          ))}
        </div>
      )}
      {move && <MoveSheet kind={move} table={table} tables={tables} onClose={() => setMove(null)} onMoved={(r) => (setMove(null), onMoved(r, move))} />}
      <ReasonSheet
        open={!!reason}
        title={
          reason?.kind === 'reject'
            ? t('waiter.rejectReason')
            : reason?.kind === 'item' && reason.item
              ? t('kds.cancelItemTitle', { item: pickLang(reason.item.name_en, reason.item.name_ur, lang) })
              : t('waiter.cancelReason')
        }
        onClose={() => setReason(null)}
        onSubmit={async (r) => {
          if (!reason) return;
          const ok =
            reason.kind === 'reject'
              ? await actions.reject(reason.order, r)
              : reason.kind === 'item' && reason.item
                ? await actions.cancelItem(reason.order, reason.item.id, r)
                : await actions.cancel(reason.order, r);
          if (ok) setReason(null);
        }}
      />
    </Sheet>
  );
}

/** Transfer: move the open session to a free table. Merge: join it into another occupied table (one bill). */
function MoveSheet({ kind, table, tables, onClose, onMoved }: { kind: 'transfer' | 'merge'; table: Table; tables: Table[]; onClose: () => void; onMoved: (r: TableMoveResponse) => void }) {
  const { t } = useI18n();
  const token = useAuth().session!.token;
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const choices = tables
    .filter((x) => x.id !== table.id && (kind === 'transfer' ? x.status === 'free' : x.status === 'occupied'))
    .sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label, undefined, { numeric: true }));
  const go = async (to: Table) => {
    setBusy(to.id);
    setErr(null);
    try {
      const r =
        kind === 'transfer'
          ? await api.post<TableMoveResponse>(`/tables/${table.id}/transfer`, { to_table_id: to.id }, { token })
          : await api.post<TableMoveResponse>(`/tables/${table.id}/merge`, { into_table_id: to.id }, { token });
      onMoved(r);
    } catch (e) {
      setErr(errorText(t, e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Sheet open onClose={onClose} title={t(kind === 'transfer' ? 'move.transferTitle' : 'move.mergeTitle', { label: table.label })}>
      <p className="mb-3 text-sm text-stone-600">{t(kind === 'transfer' ? 'move.transferHint' : 'move.mergeHint')}</p>
      {err && <p className="mb-3 rounded-lg bg-red-50 p-2 text-sm text-red-700">{err}</p>}
      {choices.length === 0 ? (
        <Empty>{t(kind === 'transfer' ? 'move.noFree' : 'move.noOccupied')}</Empty>
      ) : (
        <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
          {choices.map((x) => (
            <button
              key={x.id}
              disabled={!!busy}
              onClick={() => go(x)}
              aria-label={`${t('common.table')} ${x.label}`}
              className={cx('flex aspect-square flex-col items-center justify-center rounded-xl ring-1 transition active:scale-95 disabled:opacity-50', kind === 'transfer' ? 'bg-white ring-stone-300 hover:bg-emerald-50' : 'bg-brand-600 text-white ring-brand-700 hover:bg-brand-700')}
            >
              {busy === x.id ? <Spinner /> : <span className="font-num text-2xl font-bold">{x.label}</span>}
              {x.area && <span className="text-[10px] opacity-70">{x.area}</span>}
            </button>
          ))}
        </div>
      )}
    </Sheet>
  );
}

function ReasonSheet({ open, title, onClose, onSubmit }: { open: boolean; title: string; onClose: () => void; onSubmit: (reason: string) => void }) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const quick = ['Item finished', 'Customer changed mind', 'Duplicate order', 'Wrong table'];
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <Button
          className="w-full"
          variant="danger"
          disabled={text.trim().length < 2}
          onClick={() => {
            onSubmit(text.trim());
            setText('');
          }}
        >
          {t('common.save')}
        </Button>
      }
    >
      <div className="mb-3 flex flex-wrap gap-2">
        {quick.map((q) => (
          <button key={q} onClick={() => setText(q)} className="rounded-full bg-stone-100 px-3 py-1 text-sm hover:bg-stone-200">
            {q}
          </button>
        ))}
      </div>
      <Textarea rows={3} maxLength={200} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
    </Sheet>
  );
}

/** A takeaway / delivery ticket for the composer: a new one (kind only) or more food for an open one. */
export interface TicketTarget {
  kind: 'takeaway' | 'delivery';
  sessionId?: string;
  title?: string;
}

/** Manual order by a waiter / cashier for a customer without a phone; or a takeaway / delivery ticket from the counter. */
export function OrderComposer({
  tables,
  initialTable,
  ticket,
  onClose,
  onSent,
}: {
  tables: Table[];
  initialTable: string | null;
  ticket?: TicketTarget;
  onClose: () => void;
  onSent: (o: Order, sessionId: string | null) => void;
}) {
  const { t, lang } = useI18n();
  const { session, can } = useAuth();
  const [menu, setMenu] = useState<PublicMenu | null>(null);
  const [tableId, setTableId] = useState<string>(initialTable ?? '');
  const [lines, setLines] = useState<CartLine[]>([]);
  const [note, setNote] = useState('');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<string>('');
  const [pick, setPick] = useState<Item | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [cust, setCust] = useState({ name: '', phone: '', address: '' });
  const clientId = useRef(randomId('w'));
  const newTicket = ticket && !ticket.sessionId;
  const deliveryMissing = newTicket && ticket.kind === 'delivery' && (!cust.phone.trim() || !cust.address.trim());

  useEffect(() => {
    api
      .get<PublicMenu>(`/public/menu?lang=${lang}`)
      .then(setMenu)
      .catch((e) => setErr(errorText(t, e)));
  }, [lang, t]);

  const itemById = new Map((menu?.items ?? []).map((i) => [i.id, i]));
  const priceOf = (l: CartLine) => {
    const it = itemById.get(l.item_id);
    if (!it) return 0;
    const v = it.variants.find((x) => x.id === l.variant_id);
    return lineTotal(lineUnitPrice(it.base_price, v?.price ?? null, l.addons.map((a) => ({ price: it.addons.find((x) => x.id === a.addon_id)?.price ?? 0, qty: a.qty }))), l.qty);
  };
  const total = lines.reduce((s, l) => s + priceOf(l), 0);
  const shown = (menu?.items ?? []).filter((i) => i.available && (!cat || i.category_id === cat) && (!q || `${i.name_en} ${i.name_ur}`.toLowerCase().includes(q.toLowerCase())));
  // takeaway = no table (counter / parcel)
  const takeawayAllowed = can('orders.create');

  const send = async () => {
    setBusy(true);
    setErr(null);
    try {
      const customer = Object.fromEntries(Object.entries(cust).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
      const where = ticket
        ? { type: ticket.kind, ...(ticket.sessionId ? { session_id: ticket.sessionId } : Object.keys(customer).length ? { customer } : {}) }
        : { table_id: tableId || null, type: tableId ? 'dine_in' : 'takeaway' };
      const r = await api.post<{ order: Order }>(
        '/orders',
        {
          ...where,
          items: lines.map((l) => ({ item_id: l.item_id, variant_id: l.variant_id, addons: l.addons, qty: l.qty, ...(l.note ? { note: l.note } : {}) })),
          ...(note.trim() ? { note: note.trim() } : {}),
          client_order_id: clientId.current,
        },
        { token: session!.token },
      );
      onSent(r.order, r.order.session_id ?? null);
    } catch (e) {
      setErr(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      wide
      onClose={onClose}
      title={ticket ? (ticket.title ?? t(ticket.kind === 'delivery' ? 'ticket.newDelivery' : 'ticket.newTakeaway')) : t('waiter.newOrder')}
      footer={
        <div className="grid gap-2">
          {err && <p className="text-sm text-red-700">{err}</p>}
          {newTicket && (
            <div className="grid gap-2 sm:grid-cols-2">
              <input className="rounded-xl border border-stone-300 px-3 py-2" maxLength={80} placeholder={t('ticket.name')} aria-label={t('ticket.name')} value={cust.name} onChange={(e) => setCust({ ...cust, name: e.target.value })} />
              <input className="font-num rounded-xl border border-stone-300 px-3 py-2" inputMode="tel" maxLength={20} placeholder={t('ticket.phone')} aria-label={t('ticket.phone')} value={cust.phone} onChange={(e) => setCust({ ...cust, phone: e.target.value.replace(/[^0-9+\- ]/g, '') })} />
              {ticket.kind === 'delivery' && (
                <input className="rounded-xl border border-stone-300 px-3 py-2 sm:col-span-2" maxLength={300} placeholder={t('ticket.address')} aria-label={t('ticket.address')} value={cust.address} onChange={(e) => setCust({ ...cust, address: e.target.value })} />
              )}
              {deliveryMissing && <p className="text-xs text-amber-700 sm:col-span-2">{t('ticket.deliveryNeeds')}</p>}
            </div>
          )}
          <div className="flex items-center gap-3">
            {ticket ? (
              <Badge color={ticket.kind === 'delivery' ? 'violet' : 'blue'}>{t(ticket.kind === 'delivery' ? 'ticket.delivery' : 'ticket.takeaway')}</Badge>
            ) : (
            <Select value={tableId} onChange={(e) => setTableId(e.target.value)} className="max-w-48">
              <option value="" disabled={!takeawayAllowed}>
                {takeawayAllowed ? t('kitchen.takeaway') : t('waiter.pickTable')}
              </option>
              {tables.map((tb) => (
                <option key={tb.id} value={tb.id}>
                  {t('common.table')} {tb.label}
                </option>
              ))}
            </Select>
            )}
            <Money paisa={total} className="ms-auto text-lg font-semibold" />
            <Button disabled={busy || !lines.length || (!ticket && !tableId && !takeawayAllowed) || !!deliveryMissing} onClick={send}>
              {busy ? <Spinner /> : <Icon name="check" />} {t('waiter.send')}
            </Button>
          </div>
        </div>
      }
    >
      {!menu ? (
        <div className="flex justify-center p-8">
          <Spinner />
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-[1fr_280px]">
          <div>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('menu.search')} className="mb-2 w-full rounded-xl border border-stone-300 px-3 py-2" />
            <div className="no-scrollbar mb-2 flex gap-1.5 overflow-x-auto">
              <button onClick={() => setCat('')} className={cx('shrink-0 rounded-full px-3 py-1 text-sm', !cat ? 'bg-stone-900 text-white' : 'bg-stone-100')}>
                {t('common.all')}
              </button>
              {menu.categories.map((c) => (
                <button key={c.id} onClick={() => setCat(c.id)} className={cx('shrink-0 rounded-full px-3 py-1 text-sm', cat === c.id ? 'bg-stone-900 text-white' : 'bg-stone-100')}>
                  {pickLang(c.name_en, c.name_ur, lang)}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {shown.map((i) => (
                <button key={i.id} onClick={() => setPick(i)} className="rounded-xl bg-stone-50 p-2.5 text-start ring-1 ring-stone-200 hover:bg-brand-50">
                  <div className="text-sm font-medium leading-tight">{pickLang(i.name_en, i.name_ur, lang)}</div>
                  <Money paisa={i.variants[0]?.price ?? i.base_price} className="text-xs text-stone-500" />
                </button>
              ))}
            </div>
          </div>
          <div className="rounded-2xl bg-stone-50 p-3 ring-1 ring-stone-200">
            {lines.length === 0 ? (
              <p className="py-6 text-center text-sm text-stone-500">{t('cart.empty')}</p>
            ) : (
              <div className="grid gap-2">
                {lines.map((l) => {
                  const it = itemById.get(l.item_id);
                  const v = it?.variants.find((x) => x.id === l.variant_id);
                  return (
                    <div key={l.key} className="rounded-lg bg-white p-2 text-sm ring-1 ring-stone-200">
                      <div className="flex justify-between gap-2">
                        <span className="font-medium">
                          {it ? pickLang(it.name_en, it.name_ur, lang) : '?'}
                          {v && <span className="text-stone-500"> · {pickLang(v.name_en, v.name_ur, lang)}</span>}
                        </span>
                        <Money paisa={priceOf(l)} />
                      </div>
                      <div className="mt-1 flex justify-end">
                        <Stepper size="sm" value={l.qty} min={0} onChange={(n) => setLines((ls) => (n <= 0 ? ls.filter((x) => x.key !== l.key) : ls.map((x) => (x.key === l.key ? { ...x, qty: n } : x))))} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <Textarea className="mt-3" rows={2} placeholder={t('cart.orderNote')} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
      )}
      {pick && menu && <ItemSheet item={pick} currency={menu.restaurant.currency} onClose={() => setPick(null)} onAdd={(l) => (setLines((ls) => [...ls, l]), setPick(null))} />}
    </Sheet>
  );
}
