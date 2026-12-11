/** Business day: open with opening cash, live totals, Day close (Z-report) with counted cash, today's report. */
import { useCallback, useEffect, useState } from 'react';
import type { BusinessDay, PrintJob } from '@qrmenu/shared';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { errorText, useI18n } from '../../lib/i18n';
import { Button, Card, Field, Icon, Input, Money, Sheet, Spinner, Toggle, cx } from '../../components/ui';
import { fmtTime } from '../admin/common';
import { methodLabel, parseRupees, Row } from './parts';
import { ReportView } from './ReportView';

type ToastFn = (text: string, kind?: 'ok' | 'error') => void;

export function DayTab({ tick, toast }: { tick: number; toast: ToastFn }) {
  const { t } = useI18n();
  const token = useAuth().session!.token;
  const [day, setDay] = useState<BusinessDay | null | undefined>(undefined);
  const [cashText, setCashText] = useState('');
  const [closing, setClosing] = useState(false);
  const [lastClosed, setLastClosed] = useState<BusinessDay | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setDay((await api.get<{ day: BusinessDay | null }>('/days/current', { token })).day);
    } catch (e) {
      toast(errorText(t, e), 'error');
    }
  }, [token, t, toast]);
  useEffect(() => {
    load();
  }, [load, tick]);

  const opening = parseRupees(cashText);
  async function openDay() {
    if (opening === 'bad') return;
    setBusy(true);
    try {
      const r = await api.post<{ day: BusinessDay }>('/days/open', { opening_cash: opening ?? 0 }, { token });
      setDay(r.day);
      setCashText('');
      toast(t('day.opened'));
    } catch (e) {
      toast(errorText(t, e), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (day === undefined) return <div className="flex justify-center p-10"><Spinner className="h-7 w-7 text-brand-600" /></div>;

  const openForm = (text: string, button: string) => (
    <Card className="p-5">
      <p className="mb-3 text-stone-700">{text}</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-48">
          <span className="mb-1 block text-sm font-medium">{t('day.openingCash')}</span>
          <Input inputMode="decimal" className={cx('font-num', opening === 'bad' && 'border-red-500')} value={cashText} placeholder="0" onChange={(e) => setCashText(e.target.value)} />
        </label>
        <Button disabled={busy || opening === 'bad'} onClick={openDay}>
          {button}
        </Button>
      </div>
    </Card>
  );

  return (
    <div className="space-y-4">
      {lastClosed && <ZReport day={lastClosed} onClose={() => setLastClosed(null)} />}
      {!day && openForm(t('day.notOpen'), t('day.open'))}
      {day && (
        <>
          {day.opened_by === null && openForm(t('day.auto'), t('day.setCash'))}
          <Card className="flex flex-wrap items-center gap-3 p-4">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
              <Icon name="clock" />
            </span>
            <div>
              <div className="font-semibold">{t('day.openSince', { t: fmtTime(day.opened_at) })}</div>
              {day.opened_by_name && <div className="text-sm text-stone-500">{t('day.openedBy', { n: day.opened_by_name })}</div>}
            </div>
            <div className="ms-auto flex items-center gap-4">
              <div className="text-end">
                <div className="text-xs text-stone-500">{t('day.expected')}</div>
                <Money paisa={day.totals.cash_expected} className="text-lg font-semibold" />
              </div>
              <Button variant="dark" onClick={() => setClosing(true)}>
                {t('day.close')}
              </Button>
            </div>
          </Card>
          <ReportView query="" tick={tick} />
          <CloseDaySheet
            open={closing}
            day={day}
            onClose={() => setClosing(false)}
            onClosed={(d, job) => {
              setClosing(false);
              setLastClosed(d);
              setDay(null);
              toast(job ? `${t('day.closed')} ✓ ${t('queue.kind.report')}` : t('day.closed'));
            }}
            busy={busy}
            setBusy={setBusy}
          />
        </>
      )}
    </div>
  );
}

function CloseDaySheet({
  open,
  day,
  onClose,
  onClosed,
  busy,
  setBusy,
}: {
  open: boolean;
  day: BusinessDay;
  onClose: () => void;
  onClosed: (d: BusinessDay, job: PrintJob | null) => void;
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const { t } = useI18n();
  const token = useAuth().session!.token;
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [print, setPrint] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setCounted('');
      setNote('');
      setError(null);
    }
  }, [open]);
  const cash = parseRupees(counted);
  const diff = typeof cash === 'number' ? cash - day.totals.cash_expected : null;

  async function close() {
    if (typeof cash !== 'number') return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ day: BusinessDay; print_job: PrintJob | null }>('/days/close', { closing_cash: cash, note: note.trim() || undefined, print }, { token });
      onClosed(r.day, r.print_job);
    } catch (e) {
      const err = e as ApiError;
      if (err.code === 'OPEN_TABLES') setError(t('day.blocked', { t: ((err.details as { tables?: string[] })?.tables ?? []).join(', ') }));
      else setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('day.closeTitle')}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="dark" disabled={busy || typeof cash !== 'number'} onClick={close}>
            {t('day.close')}
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="rounded-2xl bg-stone-50 p-3 ring-1 ring-stone-200">
          <Row label={t('report.netSales')} strong>
            <Money paisa={day.totals.total} />
          </Row>
          <Row label={t('report.bills')}>{day.totals.bills}</Row>
          <Row label={t('day.openingCash')}>
            <Money paisa={day.opening_cash} />
          </Row>
          <Row label={`+ ${methodLabel(t, 'cash')}`}>
            <Money paisa={day.totals.payments.cash} />
          </Row>
          <Row label={t('day.expected')} strong>
            <Money paisa={day.totals.cash_expected} />
          </Row>
        </div>
        <Field label={t('day.counted')}>
          <Input autoFocus inputMode="decimal" className={cx('font-num text-lg', cash === 'bad' && 'border-red-500')} value={counted} onChange={(e) => setCounted(e.target.value)} />
        </Field>
        {diff !== null && (
          <div className={cx('flex justify-between rounded-xl px-4 py-2 font-semibold', diff === 0 ? 'bg-emerald-50 text-emerald-800' : diff < 0 ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-800')}>
            <span>{t('day.difference')}</span>
            <span>
              <Money paisa={Math.abs(diff)} /> {diff < 0 ? t('day.short') : diff > 0 ? t('day.over') : ''}
            </span>
          </div>
        )}
        <Field label={t('day.note')}>
          <Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Toggle checked={print} onChange={setPrint} label={t('day.print')} />
        {error && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-red-200">{error}</p>}
      </div>
    </Sheet>
  );
}

/** The frozen Z-report shown right after Day close. */
function ZReport({ day, onClose }: { day: BusinessDay; onClose: () => void }) {
  const { t } = useI18n();
  const z = day.totals;
  return (
    <Card className="p-5 ring-2 ring-emerald-300">
      <div className="mb-2 flex items-center gap-2">
        <Icon name="check" className="h-6 w-6 text-emerald-600" />
        <h3 className="text-lg font-semibold">{t('day.closeTitle')}</h3>
        <span className="text-sm text-stone-500">
          {fmtTime(day.opened_at)} – {day.closed_at ? fmtTime(day.closed_at) : ''}
        </span>
        <Button size="sm" variant="ghost" className="ms-auto" onClick={onClose}>
          <Icon name="x" className="h-4 w-4" />
        </Button>
      </div>
      <div className="grid gap-x-8 sm:grid-cols-2">
        <div>
          <Row label={t('report.bills')}>{z.bills}</Row>
          <Row label={t('report.gross')}>
            <Money paisa={z.subtotal} />
          </Row>
          <Row label={t('bill.discount')}>
            − <Money paisa={z.discount} />
          </Row>
          <Row label={t('bill.serviceCharge')}>
            <Money paisa={z.service_charge} />
          </Row>
          <Row label={t('bill.tax')}>
            <Money paisa={z.tax} />
          </Row>
          <Row label={t('report.netSales')} strong>
            <Money paisa={z.total} />
          </Row>
        </div>
        <div>
          <Row label={t('day.expected')}>
            <Money paisa={z.cash_expected} />
          </Row>
          <Row label={t('day.counted')}>{z.closing_cash === null ? '—' : <Money paisa={z.closing_cash} />}</Row>
          <Row label={t('day.difference')} strong>
            {z.cash_difference === null ? '—' : <Money paisa={z.cash_difference} />}
          </Row>
          <Row label={t('report.cancelled')}>{z.cancelled_orders}</Row>
          <Row label={t('report.voidBills')}>{z.void_bills}</Row>
        </div>
      </div>
    </Card>
  );
}
