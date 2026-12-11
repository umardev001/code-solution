/** Small pieces shared by the cashier screen and the admin pages. */
import { useEffect, useState, type ReactNode } from 'react';
import { bpToPercentString, type BillBreakdownDto, type PaymentMethod, type Printer } from '@qrmenu/shared';
import { useI18n, type TFn, type TKey } from '../../lib/i18n';
import { Button, Field, Icon, Input, Money, Sheet, cx } from '../../components/ui';

export const methodLabel = (t: TFn, m: PaymentMethod) => t(`pay.method.${m}` as TKey);

export function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatch(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return match;
}

export function Row({ label, children, strong, muted }: { label: ReactNode; children: ReactNode; strong?: boolean; muted?: boolean }) {
  return (
    <div className={cx('flex items-baseline justify-between gap-3 py-0.5', strong && 'text-lg font-semibold', muted && 'text-sm text-stone-500')}>
      <span>{label}</span>
      <span className="font-num">{children}</span>
    </div>
  );
}

/** Subtotal, discount, service charge, tax, rounding, total. */
export function Totals({ b, rates }: { b: BillBreakdownDto; rates: { tax_rate_bp: number; service_charge_bp: number; tax_inclusive: boolean } }) {
  const { t } = useI18n();
  const pct = (bp: number) => `${bpToPercentString(bp)}%`;
  return (
    <div className="space-y-0.5">
      <Row label={t('bill.subtotal')}>
        <Money paisa={b.subtotal} />
      </Row>
      {b.discount_amount > 0 && (
        <Row label={`${t('bill.discount')}${b.discount_type === 'percent' ? ` (${pct(b.discount_value)})` : ''}`}>
          <span className="text-emerald-700">
            − <Money paisa={b.discount_amount} />
          </span>
        </Row>
      )}
      {b.service_charge > 0 && (
        <Row label={`${t('bill.serviceCharge')} (${pct(rates.service_charge_bp)})`}>
          <Money paisa={b.service_charge} />
        </Row>
      )}
      {b.tax_added > 0 && (
        <Row label={`${t('bill.tax')} (${pct(rates.tax_rate_bp)})`}>
          <Money paisa={b.tax_added} />
        </Row>
      )}
      {b.rounding !== 0 && (
        <Row label={t('bill.rounding')} muted>
          <Money paisa={b.rounding} />
        </Row>
      )}
      <div className="my-1 border-t-2 border-double border-stone-300" />
      <Row label={t('bill.total')} strong>
        <Money paisa={b.total} />
      </Row>
      {b.tax_included > 0 && (
        <Row label={`${t('bill.taxInside')} (${pct(rates.tax_rate_bp)})`} muted>
          <Money paisa={b.tax_included} />
        </Row>
      )}
    </div>
  );
}

/** Printers that are not printing while slips wait: shown on top of the cashier screen. */
export function PrinterAlerts({ printers, onRetry }: { printers: Printer[]; onRetry: (p: Printer) => void }) {
  const { t } = useI18n();
  const down = printers.filter((p) => p.active && p.queued > 0 && p.status === 'offline');
  if (!down.length) return null;
  return (
    <div className="space-y-2">
      {down.map((p) => (
        <div key={p.id} role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-red-50 px-4 py-3 text-red-900 ring-1 ring-red-200">
          <Icon name="print" className="h-6 w-6 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold">{t('printer.alert', { name: p.name, n: p.queued })}</div>
            <div className="text-sm opacity-80">{p.last_error ? `${p.last_error} · ` : ''}{t('printer.alertHint')}</div>
          </div>
          <Button size="sm" variant="danger" onClick={() => onRetry(p)}>
            <Icon name="refresh" className="h-4 w-4" />
            {t('queue.retry')}
          </Button>
        </div>
      ))}
    </div>
  );
}

/** Ask for a reason (void a bill, cancel an order). */
export function ReasonSheet({ open, title, onClose, onSubmit, busy }: { open: boolean; title: string; onClose: () => void; onSubmit: (reason: string) => void; busy?: boolean }) {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (open) setReason('');
  }, [open]);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" disabled={!reason.trim() || busy} onClick={() => onSubmit(reason.trim())}>
            {t('common.yes')}
          </Button>
        </div>
      }
    >
      <Field label={t('common.reason')}>
        <Input autoFocus value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </Sheet>
  );
}

/** Rs text box for whole/decimal rupees, stored as paisa; empty = null. */
export function parseRupees(text: string): number | null | 'bad' {
  const v = text.replace(/,/g, '').trim();
  if (!v) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return 'bad';
  const [w, f = ''] = v.split('.');
  return Number(w) * 100 + Number(f.padEnd(2, '0'));
}

export const csvName = (base: string) => `${base}-${new Date().toISOString().slice(0, 10)}.csv`;
