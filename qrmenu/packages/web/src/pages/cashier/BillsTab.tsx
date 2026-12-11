/** Today's bills: number, table, total, payments; open one to reprint or void it. */
import { useCallback, useEffect, useState } from 'react';
import { pickLang, type Bill, type PrintJob } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { Badge, Button, Card, Icon, Money, Sheet, cx } from '../../components/ui';
import { fmtTime } from '../admin/common';
import { methodLabel, ReasonSheet, Row, Totals } from './parts';

type ToastFn = (text: string, kind?: 'ok' | 'error') => void;
type Status = Bill['status'];

export function BillsTab({ tick, toast }: { tick: number; toast: ToastFn }) {
  const { t } = useI18n();
  const token = useAuth().session!.token;
  const [bills, setBills] = useState<Bill[] | null>(null);
  const [filter, setFilter] = useState<Status | ''>('');
  const [open, setOpen] = useState<Bill | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ bills: Bill[] }>(`/bills?limit=500${filter ? `&status=${filter}` : ''}`, { token });
      setBills(r.bills);
      setOpen((o) => (o ? (r.bills.find((b) => b.id === o.id) ?? o) : o));
    } catch (e) {
      toast(errorText(t, e), 'error');
    }
  }, [token, filter, t, toast]);
  useEffect(() => {
    load();
  }, [load, tick]);

  const color = (s: Status) => (s === 'paid' ? 'green' : s === 'void' ? 'red' : 'violet');
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-stone-100 px-4 py-3">
        {(['', 'open', 'paid', 'void'] as const).map((s) => (
          <button
            key={s}
            onClick={() => setFilter(s)}
            className={cx('rounded-full px-3 py-1 text-sm font-medium', filter === s ? 'bg-stone-900 text-white' : 'bg-stone-100 text-stone-700')}
          >
            {s ? t(`bill.status.${s}` as TKey) : t('common.all')}
          </button>
        ))}
        <Button size="sm" variant="ghost" className="ms-auto" onClick={load}>
          <Icon name="refresh" className="h-4 w-4" />
        </Button>
      </div>
      {!bills ? null : bills.length === 0 ? (
        <p className="p-10 text-center text-stone-500">{t('bill.none')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-stone-50 text-xs uppercase text-stone-500">
              <tr>
                <th className="px-4 py-2 text-start">#</th>
                <th className="px-2 py-2 text-start">{t('common.table')}</th>
                <th className="px-2 py-2 text-start">{t('common.time')}</th>
                <th className="px-2 py-2 text-start">{t('common.status')}</th>
                <th className="px-2 py-2 text-start">{t('pay.payments')}</th>
                <th className="px-4 py-2 text-end">{t('bill.total')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {bills.map((b) => (
                <tr key={b.id} className="cursor-pointer hover:bg-brand-50" onClick={() => setOpen(b)}>
                  <td className="font-num px-4 py-2 font-semibold">{b.bill_no}</td>
                  <td className="px-2 py-2">{b.table_label ?? t('kitchen.takeaway')}</td>
                  <td className="px-2 py-2 text-stone-500">{fmtTime(b.created_at)}</td>
                  <td className="px-2 py-2">
                    <Badge color={color(b.status)}>{t(`bill.status.${b.status}` as TKey)}</Badge>
                  </td>
                  <td className="px-2 py-2 text-stone-600">{[...new Set(b.payments.map((p) => methodLabel(t, p.method)))].join(' + ')}</td>
                  <td className={cx('px-4 py-2 text-end', b.status === 'void' && 'text-stone-400 line-through')}>
                    <Money paisa={b.total} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <BillSheet bill={open} onClose={() => setOpen(null)} toast={toast} onChanged={load} />}
    </Card>
  );
}

function BillSheet({ bill, onClose, toast, onChanged }: { bill: Bill; onClose: () => void; toast: ToastFn; onChanged: () => void }) {
  const { t, lang } = useI18n();
  const { session, can } = useAuth();
  const token = session!.token;
  const [busy, setBusy] = useState(false);
  const [voiding, setVoiding] = useState(false);

  async function reprint() {
    setBusy(true);
    try {
      const r = await api.post<{ bill: Bill; print_job: PrintJob | null }>(`/bills/${bill.id}/print`, {}, { token });
      toast(r.print_job ? t('bill.sent', { n: bill.bill_no }) : t('bill.noPrinter', { n: bill.bill_no }));
      onChanged();
    } catch (e) {
      toast(errorText(t, e), 'error');
    } finally {
      setBusy(false);
    }
  }
  async function voidBill(reason: string) {
    setBusy(true);
    try {
      await api.post(`/bills/${bill.id}/void`, { reason }, { token });
      toast(t('bill.voided'));
      setVoiding(false);
      onChanged();
    } catch (e) {
      toast(errorText(t, e), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={
        <span>
          {t('bill.no', { n: bill.bill_no })} · {bill.table_label ? `${t('common.table')} ${bill.table_label}` : t('kitchen.takeaway')}
        </span>
      }
      footer={
        bill.status !== 'void' && (
          <div className="flex flex-wrap justify-end gap-2">
            {bill.status === 'open' && bill.payments.length === 0 && can('orders.cancel_any') && (
              <Button variant="dangerGhost" disabled={busy} onClick={() => setVoiding(true)}>
                {t('bill.void')}
              </Button>
            )}
            <Button variant="secondary" disabled={busy} onClick={reprint}>
              <Icon name="print" />
              {t('bill.reprint')}
            </Button>
          </div>
        )
      }
    >
      <div className="space-y-3">
        <div className="text-sm text-stone-500">
          {fmtTime(bill.created_at)}
          {bill.created_by_name ? ` · ${bill.created_by_name}` : ''}
          {bill.waiter_name ? ` · ${t('role.waiter')}: ${bill.waiter_name}` : ''}
        </div>
        {bill.status === 'void' && (
          <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-red-200">
            {t('bill.status.void')}: {bill.void_reason}
          </p>
        )}
        <div>
          {bill.lines.map((l, i) => (
            <div key={i} className="flex justify-between gap-3 py-0.5">
              <span>
                {l.qty} × {pickLang(l.name_en, l.name_ur, lang)}
                {l.variant_en ? ` (${pickLang(l.variant_en, l.variant_ur, lang)})` : ''}
                {l.addons.length > 0 && <span className="text-xs text-stone-500"> + {l.addons.map((a) => pickLang(a.name_en, a.name_ur, lang)).join(', ')}</span>}
              </span>
              <Money paisa={l.amount} />
            </div>
          ))}
        </div>
        <Totals b={bill} rates={bill.rates} />
        {bill.discount_reason && <p className="text-sm text-stone-500">{t('bill.discountReason')}: {bill.discount_reason}</p>}
        {bill.payments.length > 0 && (
          <div className="rounded-xl bg-emerald-50 p-3 ring-1 ring-emerald-200">
            {bill.payments.map((p) => (
              <Row key={p.id} label={`${methodLabel(t, p.method)} · ${fmtTime(p.created_at)}${p.received_by_name ? ` · ${p.received_by_name}` : ''}`}>
                <Money paisa={p.amount} />
              </Row>
            ))}
          </div>
        )}
        {bill.status === 'open' && (
          <Row label={t('bill.balance')} strong>
            <Money paisa={bill.balance} />
          </Row>
        )}
      </div>
      <ReasonSheet open={voiding} title={t('bill.voidReason')} busy={busy} onClose={() => setVoiding(false)} onSubmit={voidBill} />
    </Sheet>
  );
}
