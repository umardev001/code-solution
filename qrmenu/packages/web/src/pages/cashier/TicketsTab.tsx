/**
 * Takeaway / delivery tickets at the counter (spec Phase 5): a ticket is a session with no table.
 * New ticket → order (customer name / phone, address for delivery) → kitchen → bill and payment
 * like a table → "Handed over" marks the ready food served; a paid ticket closes by itself then.
 */
import { useCallback, useEffect, useState } from 'react';
import type { BillPreview, Order, SessionSummary } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { errorText, useI18n, type TFn } from '../../lib/i18n';
import { Badge, Button, Card, Empty, Icon, Money, Sheet, Spinner, Toggle, cx } from '../../components/ui';
import { OrderComposer, type TicketTarget } from '../waiter/WaiterScreen';
import { BillPanel } from './BillPanel';
import { fmtTime } from '../admin/common';

type ToastFn = (text: string, kind?: 'ok' | 'error') => void;

export function ticketTitle(t: TFn, s: Pick<SessionSummary, 'kind' | 'ticket_no' | 'session_code'>): string {
  return t('ticket.title', { kind: t(s.kind === 'delivery' ? 'ticket.delivery' : 'ticket.takeaway'), n: s.ticket_no ?? s.session_code });
}

export function TicketsTab({ tick, toast, wide }: { tick: number; toast: ToastFn; wide: boolean }) {
  const { t } = useI18n();
  const token = useAuth().session!.token;
  const [list, setList] = useState<SessionSummary[] | null>(null);
  const [today, setToday] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [composer, setComposer] = useState<TicketTarget | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ sessions: SessionSummary[] }>(`/sessions?kind=counter&status=${today ? 'today' : 'open'}`, { token });
      setList(r.sessions.sort((a, b) => Number(!!a.closed_at) - Number(!!b.closed_at) || b.opened_at - a.opened_at));
    } catch (e) {
      toast(errorText(t, e), 'error');
    }
  }, [token, today, toast, t]);
  useEffect(() => {
    const h = setTimeout(load, 150);
    return () => clearTimeout(h);
  }, [load, tick]);

  const selected = list?.find((s) => s.id === selectedId) ?? null;

  /** hand the ready food over: every ready order of the ticket becomes "served" */
  const handOver = async (s: SessionSummary) => {
    setBusy(s.id);
    try {
      const p = await api.get<BillPreview>(`/sessions/${s.id}/bill`, { token });
      for (const o of p.orders.filter((x) => x.status === 'ready')) await api.patch<{ order: Order }>(`/orders/${o.id}/status`, { status: 'served' }, { token });
      await load();
    } catch (e) {
      toast(errorText(t, e), 'error');
    } finally {
      setBusy(null);
    }
  };

  const panel = selected && (
    <BillPanel
      sid={selected.closed_at ? null : selected.id}
      ticket
      title={
        <span>
          {ticketTitle(t, selected)}
          {selected.customer_name && <span className="ms-2 text-base font-normal text-stone-500">{selected.customer_name}</span>}
        </span>
      }
      actions={
        selected.status === 'open' && (
          <Button size="sm" variant="secondary" onClick={() => setComposer({ kind: selected.kind === 'delivery' ? 'delivery' : 'takeaway', sessionId: selected.id, title: ticketTitle(t, selected) })}>
            <Icon name="plus" className="h-4 w-4" /> {t('ticket.addFood')}
          </Button>
        )
      }
      billAsked={false}
      tick={tick}
      toast={toast}
      onDone={() => {
        setSelectedId(null);
        void load();
      }}
    />
  );

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_460px]">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => setComposer({ kind: 'takeaway' })}>
            <Icon name="plus" /> {t('ticket.newTakeaway')}
          </Button>
          <Button variant="secondary" onClick={() => setComposer({ kind: 'delivery' })}>
            <Icon name="plus" /> {t('ticket.newDelivery')}
          </Button>
          <span className="ms-auto">
            <Toggle checked={today} onChange={setToday} label={t('ticket.showToday')} />
          </span>
        </div>
        {!list ? (
          <div className="flex justify-center p-10">
            <Spinner className="h-7 w-7 text-brand-600" />
          </div>
        ) : list.length === 0 ? (
          <Empty>{t('ticket.none')}</Empty>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {list.map((s) => (
              <div
                key={s.id}
                role="button"
                tabIndex={0}
                onClick={() => setSelectedId(s.id)}
                onKeyDown={(e) => e.key === 'Enter' && setSelectedId(s.id)}
                className={cx(
                  'cursor-pointer rounded-2xl bg-white p-3 text-start ring-1 ring-stone-200 transition hover:shadow-md',
                  selectedId === s.id && 'ring-4 ring-brand-500',
                  !!s.closed_at && 'opacity-60',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-num text-lg font-bold">{ticketTitle(t, s)}</span>
                  <Badge color={s.kind === 'delivery' ? 'violet' : 'blue'}>{t(s.kind === 'delivery' ? 'ticket.delivery' : 'ticket.takeaway')}</Badge>
                </div>
                {(s.customer_name || s.customer_phone) && (
                  <div className="mt-0.5 truncate text-sm text-stone-700">
                    {s.customer_name} {s.customer_phone && <span className="font-num text-stone-500">{s.customer_phone}</span>}
                  </div>
                )}
                {s.kind === 'delivery' && s.customer_address && <div className="truncate text-xs text-stone-500">{s.customer_address}</div>}
                <div className="mt-2 flex flex-wrap items-center gap-1">
                  <span className="text-xs text-stone-500">{fmtTime(s.opened_at)}</span>
                  {s.active_orders > 0 && <Badge color="orange">{t('ticket.inKitchen', { n: s.active_orders })}</Badge>}
                  {s.ready_orders > 0 && <Badge color="green">{t('ticket.ready', { n: s.ready_orders })}</Badge>}
                  {s.bill && <Badge color={s.bill.status === 'paid' ? 'green' : 'violet'}>{t('bill.no', { n: s.bill.bill_no })}</Badge>}
                  <Money paisa={s.bill?.total ?? s.amount} className="ms-auto font-semibold" />
                </div>
                {s.ready_orders > 0 && !s.closed_at && (
                  <Button
                    size="sm"
                    variant="success"
                    className="mt-2 w-full"
                    disabled={busy === s.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handOver(s);
                    }}
                  >
                    {busy === s.id ? <Spinner /> : <Icon name="check" />} {t('waiter.served')}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      {wide && <div className="lg:sticky lg:top-20 lg:self-start">{panel ?? <Card className="p-10 text-center text-stone-500">{t('ticket.pick')}</Card>}</div>}
      {!wide && selected && (
        <Sheet open onClose={() => setSelectedId(null)} wide>
          {panel}
        </Sheet>
      )}
      {composer && (
        <OrderComposer
          tables={[]}
          initialTable={null}
          ticket={composer}
          onClose={() => setComposer(null)}
          onSent={(o, sessionId) => {
            toast(t('waiter.orderSent') + ` #${o.day_no}`);
            setComposer(null);
            if (sessionId) setSelectedId(sessionId);
            void load();
          }}
        />
      )}
    </div>
  );
}
