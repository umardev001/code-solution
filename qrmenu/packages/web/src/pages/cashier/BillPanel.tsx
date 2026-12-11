/**
 * Bill of one table: merged lines of all its orders, discount (with manager/owner PIN above the
 * cashier's limit), print, then payments (cash with change, card, wallets, split).
 * Every number comes from the server: the screen only shows the preview and the saved bill.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  bpToPercentString,
  discountPercentBp,
  PAYMENT_METHODS,
  pickLang,
  type Bill,
  type BillPreview,
  type Discount,
  type Payment,
  type PaymentMethod,
  type PrintJob,
  type Session,
  type StaffSummary,
} from '@qrmenu/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { Badge, Button, Card, Field, Icon, Input, Money, Select, Spinner, cx } from '../../components/ui';
import { fmtTime } from '../admin/common';
import { methodLabel, parseRupees, ReasonSheet, Row, Totals } from './parts';

type ToastFn = (text: string, kind?: 'ok' | 'error') => void;

function parseDiscount(type: 'percent' | 'amount', text: string): Discount | null | 'bad' {
  const v = text.replace(/,/g, '').trim();
  if (!v) return null;
  if (type === 'percent') {
    if (!/^\d+(\.\d{1,2})?$/.test(v)) return 'bad';
    const bp = Math.round(Number(v) * 100);
    if (bp > 10000) return 'bad';
    return bp === 0 ? null : { type, value: bp };
  }
  const p = parseRupees(v);
  if (p === 'bad') return 'bad';
  return p ? { type, value: p } : null;
}

const sameDiscount = (bill: Bill, d: Discount | null) =>
  d === null ? bill.discount_amount === 0 : bill.discount_type === d.type && bill.discount_value === d.value;

export function BillPanel({
  sid,
  title,
  ticket,
  actions,
  billAsked,
  tick,
  toast,
  onDone,
}: {
  /** the open session (a table's or a takeaway / delivery ticket's) */
  sid: string | null;
  title: ReactNode;
  /** a takeaway / delivery ticket: "Close ticket" instead of "Free table" */
  ticket?: boolean;
  /** extra buttons in the header (e.g. "Add food") */
  actions?: ReactNode;
  billAsked: boolean;
  tick: number;
  toast: ToastFn;
  onDone: () => void;
}) {
  const { t, lang } = useI18n();
  const { session: auth, can } = useAuth();
  const token = auth!.token;
  const [preview, setPreview] = useState<BillPreview | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [dType, setDType] = useState<'percent' | 'amount'>('percent');
  const [dText, setDText] = useState('');
  const [reason, setReason] = useState('');
  const [approver, setApprover] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [editDiscount, setEditDiscount] = useState(false);
  const [approvers, setApprovers] = useState<StaffSummary[]>([]);
  const initFor = useRef<string | null>(null);

  // a different table: start clean
  useEffect(() => {
    setPreview(null);
    setDText('');
    setReason('');
    setPin('');
    setApprover('');
    setEditDiscount(false);
    initFor.current = null;
  }, [sid]);

  const discount = useMemo(() => parseDiscount(dType, dText), [dType, dText]);

  const load = useCallback(async () => {
    if (!sid) return;
    const q = discount && discount !== 'bad' ? `?discount_type=${discount.type}&discount_value=${discount.value}` : '';
    try {
      const p = await api.get<BillPreview>(`/sessions/${sid}/bill${q}`, { token });
      setPreview(p);
      setLoadError(null);
      // the first time a saved bill shows up, fill the discount boxes from it
      if (p.bill && initFor.current !== p.bill.id) {
        initFor.current = p.bill.id;
        if (p.bill.discount_type && p.bill.discount_value > 0) {
          setDType(p.bill.discount_type);
          setDText(p.bill.discount_type === 'percent' ? bpToPercentString(p.bill.discount_value) : String(p.bill.discount_value / 100));
          setReason(p.bill.discount_reason ?? '');
        }
      }
    } catch (e) {
      setLoadError(e);
    }
  }, [sid, token, discount]);

  useEffect(() => {
    const h = setTimeout(load, 200);
    return () => clearTimeout(h);
  }, [load, tick]);

  const bill = preview?.bill ?? null;
  const locked = !!bill && (bill.status === 'paid' || bill.payments.length > 0);
  const subtotal = preview?.breakdown.subtotal ?? 0;
  const bp = discount && discount !== 'bad' ? discountPercentBp(subtotal, discount) : 0;
  const limit = preview?.discount_limit_bp ?? null;
  const needsApproval = limit !== null && bp > limit;
  const dirty = !bill || bill.status === 'void' || !sameDiscount(bill, discount && discount !== 'bad' ? discount : null) || preview!.breakdown.total !== bill.total;

  useEffect(() => {
    if (!needsApproval || approvers.length) return;
    api
      .get<{ staff: StaffSummary[] }>('/auth/staff')
      .then((r) => setApprovers(r.staff.filter((s) => (s.role === 'owner' || s.role === 'manager') && s.id !== auth!.user.id)))
      .catch(() => undefined);
  }, [needsApproval, approvers.length, auth]);

  async function makeBill(print: boolean) {
    if (!sid || discount === 'bad') return;
    setBusy(true);
    try {
      const r = await api.post<{ bill: Bill; print_job: PrintJob | null }>(
        `/sessions/${sid}/bill`,
        {
          discount: discount ?? null,
          discount_reason: discount && reason.trim() ? reason.trim() : undefined,
          approval: needsApproval ? { user_id: approver, pin } : undefined,
          print,
        },
        { token },
      );
      const n = r.bill.bill_no;
      toast(print ? (r.print_job ? t('bill.sent', { n }) : t('bill.noPrinter', { n })) : t('bill.made', { n }));
      setPin('');
      setEditDiscount(false);
      initFor.current = r.bill.id;
      await load();
    } catch (e) {
      toast(errorText(t, e), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function reprint() {
    if (!bill) return;
    setBusy(true);
    try {
      const r = await api.post<{ bill: Bill; print_job: PrintJob | null }>(`/bills/${bill.id}/print`, {}, { token });
      toast(r.print_job ? t('bill.sent', { n: bill.bill_no }) : t('bill.noPrinter', { n: bill.bill_no }));
    } catch (e) {
      toast(errorText(t, e), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function voidBill(why: string) {
    if (!bill) return;
    setBusy(true);
    try {
      await api.post(`/bills/${bill.id}/void`, { reason: why }, { token });
      toast(t('bill.voided'));
      setVoiding(false);
      initFor.current = null;
      setDText('');
      await load();
    } catch (e) {
      toast(errorText(t, e), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function freeTable() {
    if (!sid) return;
    setBusy(true);
    try {
      await api.post(`/sessions/${sid}/close`, {}, { token });
      toast(t(ticket ? 'ticket.closed' : 'waiter.tableFreed'));
      onDone();
    } catch (e) {
      toast(errorText(t, e), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (!sid) {
    return (
      <Card className="p-8 text-center text-stone-500">
        <div className="mb-1 text-lg font-semibold text-stone-800">{title}</div>
        {t('cashier.noOrders')}
      </Card>
    );
  }
  if (!preview) {
    return (
      <Card className="flex justify-center p-10 text-stone-500">{loadError ? <p>{errorText(t, loadError)}</p> : <Spinner className="h-7 w-7 text-brand-600" />}</Card>
    );
  }

  const shown = bill && !dirty ? bill : preview.breakdown;
  const orders = preview.orders.filter((o) => o.status !== 'cancelled' && o.status !== 'rejected');

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-stone-100 px-5 py-3">
        <div className="text-xl font-semibold">{title}</div>
        {actions}
        {bill && bill.status !== 'void' && <Badge color={bill.status === 'paid' ? 'green' : 'violet'}>{t('bill.no', { n: bill.bill_no })} · {t(`bill.status.${bill.status}` as TKey)}</Badge>}
        {billAsked && <Badge color="amber">{t('cashier.billRequested')}</Badge>}
        <span className="ms-auto text-xs text-stone-500">
          {t('cashier.orders')}: {orders.map((o) => `#${o.day_no}`).join(', ')}
        </span>
      </div>

      <div className="space-y-4 px-5 py-4">
        {preview.pending_orders > 0 && <Note kind="red">{t('cashier.pending', { n: preview.pending_orders })}</Note>}
        {preview.active_orders > 0 && <Note kind="amber">{t('cashier.inKitchen', { n: preview.active_orders })}</Note>}

        {/* lines */}
        <div>
          <div className="mb-1 grid grid-cols-[1fr_auto_auto] gap-3 border-b border-stone-200 pb-1 text-xs font-semibold uppercase text-stone-500">
            <span>{t('bill.item')}</span>
            <span className="text-end">{t('bill.qty')}</span>
            <span className="w-24 text-end">{t('bill.amount')}</span>
          </div>
          {preview.lines.length === 0 && <p className="py-3 text-center text-sm text-stone-500">{t('cashier.noOrders')}</p>}
          {preview.lines.map((l, i) => (
            <div key={i} className="grid grid-cols-[1fr_auto_auto] gap-3 py-1">
              <div className="min-w-0">
                <div className="font-medium">
                  {pickLang(l.name_en, l.name_ur, lang)}
                  {l.variant_en && <span className="text-stone-500"> ({pickLang(l.variant_en, l.variant_ur, lang)})</span>}
                </div>
                {l.addons.length > 0 && (
                  <div className="text-xs text-stone-500">+ {l.addons.map((a) => `${pickLang(a.name_en, a.name_ur, lang)}${a.qty > 1 ? ` ×${a.qty}` : ''}`).join(', ')}</div>
                )}
              </div>
              <span className="font-num text-end">{l.qty}</span>
              <Money paisa={l.amount} className="w-24 text-end" />
            </div>
          ))}
        </div>

        {/* discount: open while making the bill; after that a one-line summary with "Change" */}
        {!locked && preview.lines.length > 0 && bill && bill.status === 'open' && !dirty && !editDiscount && (
          <div className="flex items-center gap-2 rounded-xl bg-stone-50 px-3 py-2 text-sm ring-1 ring-stone-200">
            <span className="text-stone-600">
              {bill.discount_amount > 0
                ? `${t('bill.discount')}: ${bill.discount_type === 'percent' ? `${bpToPercentString(bill.discount_value)}%` : `Rs ${(bill.discount_value / 100).toLocaleString('en-PK')}`}${bill.discount_reason ? ` · ${bill.discount_reason}` : ''}`
                : t('bill.noDiscount')}
            </span>
            <button type="button" className="ms-auto font-medium text-brand-700 hover:underline" onClick={() => setEditDiscount(true)}>
              {t('bill.changeDiscount')}
            </button>
          </div>
        )}
        {!locked && preview.lines.length > 0 && (!bill || bill.status !== 'open' || dirty || editDiscount) && (
          <div className="rounded-2xl bg-stone-50 p-3 ring-1 ring-stone-200">
            <div className="flex flex-wrap items-end gap-2">
              <div className="inline-flex rounded-xl bg-white p-1 ring-1 ring-stone-300">
                {(['percent', 'amount'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setDType(k)}
                    className={cx('rounded-lg px-3 py-1.5 text-sm font-semibold', dType === k ? 'bg-brand-600 text-white' : 'text-stone-600')}
                  >
                    {k === 'percent' ? t('bill.percent') : t('bill.rupees')}
                  </button>
                ))}
              </div>
              <label className="min-w-24 flex-1">
                <span className="mb-1 block text-xs font-medium text-stone-600">{t('bill.discountValue')}</span>
                <Input inputMode="decimal" value={dText} onChange={(e) => setDText(e.target.value)} placeholder="0" className={cx('font-num', discount === 'bad' && 'border-red-500')} />
              </label>
              <label className="min-w-40 flex-[2]">
                <span className="mb-1 block text-xs font-medium text-stone-600">{t('bill.discountReason')}</span>
                <Input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
              </label>
            </div>
            <div className="mt-1 text-xs text-stone-500">{limit === null ? '' : t('bill.limit', { p: bpToPercentString(limit) })}</div>
            {needsApproval && (
              <div className="mt-2 rounded-xl bg-amber-50 p-3 text-amber-900 ring-1 ring-amber-200">
                <p className="text-sm font-medium">{t('bill.needsApproval', { p: bpToPercentString(limit ?? 0) })}</p>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <Field label={t('bill.approver')}>
                    <Select value={approver} onChange={(e) => setApprover(e.target.value)}>
                      <option value="">—</option>
                      {approvers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({t(`role.${s.role}` as TKey)})
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={t('bill.approverPin')}>
                    <Input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
                  </Field>
                </div>
              </div>
            )}
          </div>
        )}
        {locked && bill?.status === 'open' && <Note kind="stone">{t('bill.locked')}</Note>}

        <Totals b={shown} rates={preview.rates} />

        {/* bill actions */}
        {!locked && preview.lines.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {dirty ? (
              <>
                <Button
                  size="lg"
                  className="flex-1"
                  disabled={busy || discount === 'bad' || preview.pending_orders > 0 || (needsApproval && (!approver || pin.length < 4))}
                  onClick={() => makeBill(true)}
                >
                  <Icon name="print" />
                  {bill && bill.status === 'open' ? t('bill.update') : t('bill.make')}
                </Button>
                <Button variant="secondary" disabled={busy || discount === 'bad' || preview.pending_orders > 0 || (needsApproval && (!approver || pin.length < 4))} onClick={() => makeBill(false)}>
                  {t('bill.makeNoPrint')}
                </Button>
              </>
            ) : (
              <Button variant="secondary" disabled={busy} onClick={reprint}>
                <Icon name="print" />
                {t('bill.reprint')}
              </Button>
            )}
            {bill && bill.status === 'open' && can('orders.cancel_any') && (
              <Button variant="dangerGhost" disabled={busy} onClick={() => setVoiding(true)}>
                {t('bill.void')}
              </Button>
            )}
          </div>
        )}

        {/* payments */}
        {bill && bill.status !== 'void' && !dirty && (
          <Payments
            bill={bill}
            busy={busy}
            setBusy={setBusy}
            toast={toast}
            onPaid={async (completed, session) => {
              if (completed && session.status === 'closed') {
                toast(t('pay.done'));
                onDone();
                return;
              }
              toast(completed ? t('pay.doneWaiting') : t('pay.split'));
              await load();
            }}
          />
        )}
        {locked && bill?.status === 'paid' && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={busy} onClick={reprint}>
              <Icon name="print" />
              {t('bill.reprint')}
            </Button>
            {preview.session.status !== 'closed' && (
              <Button variant="success" disabled={busy || preview.active_orders > 0} onClick={freeTable} title={preview.active_orders > 0 ? t('waiter.closeBlocked') : undefined}>
                <Icon name="check" />
                {t(ticket ? 'ticket.close' : 'waiter.closeTable')}
              </Button>
            )}
          </div>
        )}
      </div>
      <ReasonSheet open={voiding} title={t('bill.voidReason')} busy={busy} onClose={() => setVoiding(false)} onSubmit={voidBill} />
    </Card>
  );
}

function Note({ kind, children }: { kind: 'red' | 'amber' | 'stone'; children: React.ReactNode }) {
  const c = { red: 'bg-red-50 text-red-900 ring-red-200', amber: 'bg-amber-50 text-amber-900 ring-amber-200', stone: 'bg-stone-100 text-stone-700 ring-stone-200' }[kind];
  return <div className={cx('rounded-xl px-3 py-2 text-sm ring-1', c)}>{children}</div>;
}

/** Bank notes a customer is likely to hand over for this amount. */
function quickCash(amount: number): number[] {
  const out = new Set<number>([amount]);
  for (const step of [10000, 50000, 100000, 500000]) {
    const v = Math.ceil(amount / step) * step;
    if (v > amount) out.add(v);
  }
  return [...out].sort((a, b) => a - b).slice(0, 4);
}

function Payments({
  bill,
  busy,
  setBusy,
  toast,
  onPaid,
}: {
  bill: Bill;
  busy: boolean;
  setBusy: (b: boolean) => void;
  toast: ToastFn;
  onPaid: (completed: boolean, session: Session) => void;
}) {
  const { t } = useI18n();
  const token = useAuth().session!.token;
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [amountText, setAmountText] = useState('');
  const [receivedText, setReceivedText] = useState('');
  const [reference, setReference] = useState('');

  useEffect(() => {
    setAmountText(String(bill.balance / 100));
    setReceivedText('');
    setReference('');
  }, [bill.id, bill.balance]);

  const amount = parseRupees(amountText);
  const received = parseRupees(receivedText);
  const amountOk = typeof amount === 'number' && amount > 0 && amount <= bill.balance;
  const receivedOk = method !== 'cash' || received === null || (typeof received === 'number' && typeof amount === 'number' && received >= amount);
  const change = method === 'cash' && typeof received === 'number' && typeof amount === 'number' && received >= amount ? received - amount : null;

  async function pay() {
    if (!amountOk || !receivedOk) return;
    setBusy(true);
    try {
      const r = await api.post<{ bill: Bill; payment: Payment; session: Session; completed: boolean }>(
        `/bills/${bill.id}/payments`,
        {
          method,
          amount,
          tendered: method === 'cash' && typeof received === 'number' ? received : undefined,
          reference: method !== 'cash' && reference.trim() ? reference.trim() : undefined,
        },
        { token },
      );
      onPaid(r.completed, r.session);
    } catch (e) {
      toast(errorText(t, e), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      {bill.payments.length > 0 && (
        <div className="rounded-2xl bg-emerald-50 p-3 ring-1 ring-emerald-200">
          <div className="mb-1 text-sm font-semibold text-emerald-900">{t('pay.payments')}</div>
          {bill.payments.map((p) => (
            <Row key={p.id} label={`${methodLabel(t, p.method)}${p.reference ? ` · ${p.reference}` : ''} · ${fmtTime(p.created_at)}`}>
              <Money paisa={p.amount} />
              {p.change > 0 && (
                <span className="ms-2 text-xs text-stone-500">
                  ({t('pay.change')}: <Money paisa={p.change} />)
                </span>
              )}
            </Row>
          ))}
          <Row label={t('bill.paid')} strong>
            <Money paisa={bill.paid} />
          </Row>
        </div>
      )}
      {bill.balance > 0 && (
        <div className="rounded-2xl p-3 ring-2 ring-brand-200">
          <Row label={t('bill.balance')} strong>
            <Money paisa={bill.balance} />
          </Row>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {PAYMENT_METHODS.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMethod(m)}
                className={cx('rounded-xl px-3 py-2 text-sm font-semibold ring-1', method === m ? 'bg-stone-900 text-white ring-stone-900' : 'bg-white text-stone-700 ring-stone-300')}
              >
                {methodLabel(t, m)}
              </button>
            ))}
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <Field label={t('pay.amount')} hint={typeof amount === 'number' && amount > bill.balance ? t('pay.tooMuch') : undefined}>
              <Input inputMode="decimal" className={cx('font-num', !amountOk && 'border-red-500')} value={amountText} onChange={(e) => setAmountText(e.target.value)} />
            </Field>
            {method === 'cash' ? (
              <Field label={t('pay.received')}>
                <Input inputMode="decimal" className={cx('font-num', !receivedOk && 'border-red-500')} value={receivedText} onChange={(e) => setReceivedText(e.target.value)} />
              </Field>
            ) : (
              <Field label={t('pay.reference')}>
                <Input value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} />
              </Field>
            )}
          </div>
          {method === 'cash' && typeof amount === 'number' && amount > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {quickCash(amount).map((v) => (
                <button key={v} type="button" onClick={() => setReceivedText(String(v / 100))} className="font-num rounded-lg bg-stone-100 px-2.5 py-1 text-sm ring-1 ring-stone-200 hover:bg-stone-200">
                  {v === amount ? t('pay.exact') : <Money paisa={v} />}
                </button>
              ))}
            </div>
          )}
          {change !== null && (
            <div className="mt-3 flex items-center justify-between rounded-xl bg-emerald-600 px-4 py-2 text-white">
              <span className="font-medium">{t('pay.change')}</span>
              <Money paisa={change} className="text-2xl font-bold" />
            </div>
          )}
          <Button size="lg" variant="success" className="mt-3 w-full" disabled={busy || !amountOk || !receivedOk} onClick={pay}>
            {t('pay.add', { a: typeof amount === 'number' ? `${methodLabel(t, method)} Rs ${(amount / 100).toLocaleString('en-PK')}` : methodLabel(t, method) })}
          </Button>
        </div>
      )}
    </div>
  );
}
