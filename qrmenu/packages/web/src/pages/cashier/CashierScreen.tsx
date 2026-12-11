/**
 * Cashier counter (spec Section 3, 5, 12): tables with their bills, today's bills, the print queue
 * and the business day (Day close / Z-report). Live over WebSocket; a printer that stops printing
 * shows a red alert on every tab until its waiting slips are printed.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Printer, ServerEvent, Table } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useStored, useToast, useWakeLock } from '../../lib/hooks';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { useStaffFeed } from '../../lib/staffFeed';
import { StaffShell } from '../../components/StaffShell';
import { Badge, Card, Icon, Sheet, Toast, cx } from '../../components/ui';
import { BillPanel } from './BillPanel';
import { BillsTab } from './BillsTab';
import { DayTab } from './DayTab';
import { PrinterAlerts, useMedia } from './parts';
import { QueueTab } from './QueueTab';
import { TicketsTab } from './TicketsTab';

type Tab = 'tables' | 'tickets' | 'bills' | 'queue' | 'day';
const TABS: { id: Tab; key: TKey; icon: string }[] = [
  { id: 'tables', key: 'cashier.tables', icon: 'grid' },
  { id: 'tickets', key: 'ticket.tab', icon: 'cart' },
  { id: 'bills', key: 'cashier.bills', icon: 'receipt' },
  { id: 'queue', key: 'cashier.queue', icon: 'print' },
  { id: 'day', key: 'cashier.day', icon: 'chart' },
];

export function CashierScreen() {
  const { t } = useI18n();
  const token = useAuth().session!.token;
  const [tab, setTab] = useStored<Tab>('qrmenu.cashier.tab', 'tables');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [printers, setPrinters] = useState<Printer[]>([]);
  const { toast, show } = useToast();
  const wide = useMedia('(min-width: 1024px)');
  useWakeLock();

  const bump = useCallback(() => setTick((x) => x + 1), []);
  const onEvent = useCallback(
    (e: ServerEvent) => {
      switch (e.type) {
        case 'printer.status': {
          const p = e.data as Printer;
          setPrinters((list) => (list.some((x) => x.id === p.id) ? list.map((x) => (x.id === p.id ? p : x)) : [...list, p]));
          break;
        }
        case 'bill.updated':
        case 'session.updated':
        case 'order.created':
        case 'order.updated':
        case 'order.cancelled':
          bump();
          break;
      }
    },
    [bump],
  );
  const feed = useStaffFeed({ statuses: 'pending_approval', tables: true, calls: true, deviceName: 'Cashier', onEvent });

  // printers for the alert banner: at start, then every 15 s (the WebSocket also pushes changes)
  const loadPrinters = useCallback(async () => {
    try {
      setPrinters((await api.get<{ printers: Printer[] }>('/print-jobs?limit=1', { token })).printers);
    } catch {
      /* banner only */
    }
  }, [token]);
  useEffect(() => {
    loadPrinters();
    const h = setInterval(loadPrinters, 15_000);
    return () => clearInterval(h);
  }, [loadPrinters]);

  const retry = useCallback(
    async (p: Printer) => {
      try {
        const r = await api.post<{ printer: Printer; retried: number }>(`/printers/${p.id}/retry`, {}, { token });
        setPrinters((list) => list.map((x) => (x.id === p.id ? r.printer : x)));
        bump();
      } catch (e) {
        show(errorText(t, e), 'error');
      }
    },
    [token, bump, show, t],
  );

  const billAsked = useMemo(() => new Set(feed.calls.filter((c) => c.status === 'open' && c.type === 'bill').map((c) => c.table_id)), [feed.calls]);
  const tables = useMemo(() => [...feed.tables].sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label, undefined, { numeric: true })), [feed.tables]);
  const selected = tables.find((x) => x.id === selectedId) ?? null;

  const panel = selected && <BillPanel sid={selected.current_session_id} title={`${t('common.table')} ${selected.label}`} billAsked={billAsked.has(selected.id)} tick={tick} toast={show} onDone={() => setSelectedId(null)} />;

  return (
    <StaffShell
      title={t('cashier.title')}
      live={feed.live}
      nav={
        <nav className="no-scrollbar ms-2 flex gap-1 overflow-x-auto">
          {TABS.map((x) => (
            <button
              key={x.id}
              onClick={() => setTab(x.id)}
              className={cx('flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium', tab === x.id ? 'bg-brand-600 text-white' : 'text-stone-600 hover:bg-stone-100')}
            >
              <Icon name={x.icon} className="h-4 w-4" />
              <span className="hidden sm:inline">{t(x.key)}</span>
            </button>
          ))}
        </nav>
      }
    >
      <div className="mx-auto max-w-7xl space-y-4 p-3 md:p-5">
        <PrinterAlerts printers={printers} onRetry={retry} />
        {tab === 'tables' && (
          <div className="grid gap-4 lg:grid-cols-[1fr_460px]">
            <TableGrid tables={tables} billAsked={billAsked} selectedId={selectedId} onSelect={setSelectedId} />
            {wide && <div className="lg:sticky lg:top-20 lg:self-start">{panel ?? <Card className="p-10 text-center text-stone-500">{t('cashier.pickTable')}</Card>}</div>}
          </div>
        )}
        {tab === 'tickets' && <TicketsTab tick={tick} toast={show} wide={wide} />}
        {tab === 'bills' && <BillsTab tick={tick} toast={show} />}
        {tab === 'queue' && <QueueTab tick={tick} toast={show} onPrinters={setPrinters} onRetry={retry} />}
        {tab === 'day' && <DayTab tick={tick} toast={show} />}
      </div>
      {!wide && tab === 'tables' && selected && (
        <Sheet open onClose={() => setSelectedId(null)} wide>
          {panel}
        </Sheet>
      )}
      <Toast toast={toast} />
    </StaffShell>
  );
}

function TableGrid({ tables, billAsked, selectedId, onSelect }: { tables: Table[]; billAsked: Set<string>; selectedId: string | null; onSelect: (id: string) => void }) {
  const { t } = useI18n();
  const style = (x: Table) =>
    x.status === 'bill_printed' ? 'bg-violet-50 ring-violet-300' : x.status === 'occupied' ? 'bg-amber-50 ring-amber-300' : 'bg-white ring-stone-200 text-stone-500';
  return (
    <div className="grid grid-cols-3 content-start gap-3 sm:grid-cols-4 xl:grid-cols-5">
      {tables.map((x) => (
        <button
          key={x.id}
          aria-label={`${t('common.table')} ${x.label}`}
          onClick={() => onSelect(x.id)}
          className={cx('relative flex min-h-24 flex-col items-start rounded-2xl p-3 text-start ring-1 transition hover:shadow-md', style(x), selectedId === x.id && 'ring-4 ring-brand-500')}
        >
          <span className="font-num text-2xl font-bold text-stone-900">{x.label}</span>
          <span className="text-xs font-medium">
            {x.status === 'bill_printed' ? t('cashier.billPrinted') : x.status === 'occupied' ? t('waiter.occupied') : t('waiter.free')}
          </span>
          <span className="mt-auto flex flex-wrap gap-1 pt-1">
            {x.active_orders > 0 && (
              <Badge color="orange">
                <Icon name="fire" className="me-0.5 h-3 w-3" />
                {x.active_orders}
              </Badge>
            )}
            {x.pending_approval > 0 && <Badge color="red">{t('waiter.pending')}</Badge>}
            {billAsked.has(x.id) && <Badge color="amber">{t('cashier.billRequested')}</Badge>}
          </span>
        </button>
      ))}
    </div>
  );
}
