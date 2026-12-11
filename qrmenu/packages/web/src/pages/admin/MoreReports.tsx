/** Phase 5 reports: orders / sales by hour, per staff member, and cancellations (with CSV for Excel). */
import { useEffect, useState, type ReactNode } from 'react';
import type { CancellationsReport, HourlyReport, StaffReport } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { downloadFile } from '../../lib/files';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { Button, Card, Icon, Money, Spinner } from '../../components/ui';
import { csvName } from '../cashier/parts';
import { fmtTime } from './common';

function useReport<T>(path: string, query: string) {
  const token = useAuth().session!.token;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let stop = false;
    setData(null);
    api
      .get<T>(`${path}${query}`, { token })
      .then((r) => !stop && (setData(r), setError(null)))
      .catch((e) => !stop && setError(e));
    return () => {
      stop = true;
    };
  }, [path, query, token]);
  const csv = (name: string) => downloadFile(`${path}${query}${query ? '&' : '?'}format=csv`, token, csvName(name)).catch(setError);
  return { data, error, csv };
}

function Frame({ title, onCsv, error, loading, children }: { title: ReactNode; onCsv: () => void; error: unknown; loading: boolean; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center gap-2 border-b border-stone-100 px-4 py-3">
        <span className="font-semibold">{title}</span>
        <Button size="sm" variant="secondary" className="ms-auto" onClick={onCsv}>
          <Icon name="download" className="h-4 w-4" />
          {t('report.csv')}
        </Button>
      </div>
      {error ? (
        <p className="p-8 text-center text-stone-600">{errorText(t, error)}</p>
      ) : loading ? (
        <div className="flex justify-center p-10">
          <Spinner className="h-7 w-7 text-brand-600" />
        </div>
      ) : (
        <div className="overflow-x-auto">{children}</div>
      )}
    </Card>
  );
}

const th = 'px-3 py-2 text-xs font-semibold uppercase tracking-wide text-stone-500';
const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

export function HourlyReportView({ query }: { query: string }) {
  const { t } = useI18n();
  const r = useReport<HourlyReport>('/reports/hourly', query);
  const rows = r.data?.hours.filter((h) => h.orders > 0 || h.bills > 0) ?? [];
  const max = Math.max(1, ...rows.map((h) => h.sales));
  return (
    <Frame title={t('report.tab.hourly')} onCsv={() => r.csv('sales-by-hour')} error={r.error} loading={!r.data}>
      {r.data && r.data.busiest_hour !== null && <p className="px-4 pt-3 text-sm text-stone-600">{t('report.busiest', { h: hourLabel(r.data.busiest_hour) })}</p>}
      {rows.length === 0 ? (
        <p className="p-8 text-center text-stone-500">{t('report.noData')}</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="text-start">
            <tr>
              <th className={`${th} text-start`}>{t('report.hour')}</th>
              <th className={`${th} text-end`}>{t('report.orders')}</th>
              <th className={`${th} text-end`}>{t('report.itemCount')}</th>
              <th className={`${th} text-end`}>{t('report.bills')}</th>
              <th className={`${th} text-end`}>{t('report.sales')}</th>
              <th className={`${th} w-2/5`} aria-hidden />
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {rows.map((h) => (
              <tr key={h.hour} className={h.hour === r.data!.busiest_hour ? 'font-semibold' : undefined}>
                <td className="font-num px-3 py-1.5">{hourLabel(h.hour)}</td>
                <td className="font-num px-3 py-1.5 text-end">{h.orders}</td>
                <td className="font-num px-3 py-1.5 text-end">{h.items}</td>
                <td className="font-num px-3 py-1.5 text-end">{h.bills}</td>
                <td className="px-3 py-1.5 text-end">
                  <Money paisa={h.sales} />
                </td>
                <td className="px-3 py-1.5">
                  {/* single-series data bar: one hue, rounded end, anchored at the start */}
                  <div className="h-2 rounded-e bg-brand-500" style={{ width: `${(h.sales / max) * 100}%`, minWidth: h.sales > 0 ? 4 : 0 }} title={`${hourLabel(h.hour)} · ${h.bills} ${t('report.bills')}`} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Frame>
  );
}

export function StaffReportView({ query }: { query: string }) {
  const { t } = useI18n();
  const r = useReport<StaffReport>('/reports/staff', query);
  const rows = r.data?.staff ?? [];
  return (
    <Frame title={t('report.tab.staff')} onCsv={() => r.csv('staff')} error={r.error} loading={!r.data}>
      {rows.length === 0 ? (
        <p className="p-8 text-center text-stone-500">{t('report.noData')}</p>
      ) : (
        <table className="w-full whitespace-nowrap text-sm">
          <thead>
            <tr>
              <th className={`${th} text-start`}>{t('report.staffName')}</th>
              <th className={`${th} text-end`}>{t('report.taken')}</th>
              <th className={`${th} text-end`}>{t('report.approved')}</th>
              <th className={`${th} text-end`}>{t('report.served')}</th>
              <th className={`${th} text-end`}>{t('report.bills')}</th>
              <th className={`${th} text-end`}>{t('report.payments')}</th>
              <th className={`${th} text-end`}>{t('report.discounts')}</th>
              <th className={`${th} text-end`}>{t('report.cancellations')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {rows.map((s) => (
              <tr key={s.user_id ?? s.name}>
                <td className="px-3 py-2">
                  <div className="font-medium">{s.name}</div>
                  {s.role && <div className="text-xs text-stone-500">{t(`role.${s.role}` as TKey)}</div>}
                </td>
                <td className="px-3 py-2 text-end">
                  <span className="font-num">{s.orders}</span>
                  {s.order_amount > 0 && <Money paisa={s.order_amount} className="block text-xs text-stone-500" />}
                </td>
                <td className="font-num px-3 py-2 text-end">{s.approved}</td>
                <td className="font-num px-3 py-2 text-end">{s.served}</td>
                <td className="font-num px-3 py-2 text-end">{s.bills}</td>
                <td className="px-3 py-2 text-end">
                  <span className="font-num">{s.payments}</span>
                  {s.payments_amount > 0 && <Money paisa={s.payments_amount} className="block text-xs text-stone-500" />}
                </td>
                <td className="px-3 py-2 text-end">
                  <span className="font-num">{s.discounts}</span>
                  {s.discount_amount > 0 && <Money paisa={s.discount_amount} className="block text-xs text-stone-500" />}
                </td>
                <td className="px-3 py-2 text-end">
                  <span className="font-num">{s.cancellations}</span>
                  {s.cancelled_amount > 0 && <Money paisa={s.cancelled_amount} className="block text-xs text-red-700" />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Frame>
  );
}

export function CancellationsReportView({ query }: { query: string }) {
  const { t } = useI18n();
  const r = useReport<CancellationsReport>('/reports/cancellations', query);
  return (
    <Frame title={t('report.tab.cancellations')} onCsv={() => r.csv('cancellations')} error={r.error} loading={!r.data}>
      {r.data && (
        <>
          {r.data.totals.length > 0 && (
            <div className="flex flex-wrap gap-2 px-4 pt-3">
              {r.data.totals.map((x) => (
                <span key={x.kind} className="rounded-full bg-stone-100 px-3 py-1 text-sm">
                  {t(`report.kind.${x.kind}` as TKey)}: <span className="font-num font-semibold">{x.count}</span> · <Money paisa={x.amount} />
                </span>
              ))}
            </div>
          )}
          {r.data.rows.length === 0 ? (
            <p className="p-8 text-center text-stone-500">{t('report.noData')}</p>
          ) : (
            <table className="mt-2 w-full text-sm">
              <thead>
                <tr>
                  <th className={`${th} text-start`}>{t('report.when')}</th>
                  <th className={`${th} text-start`}>{t('report.kind')}</th>
                  <th className={`${th} text-start`}>{t('report.ref')}</th>
                  <th className={`${th} text-end`}>{t('report.amount')}</th>
                  <th className={`${th} text-start`}>{t('report.reason')}</th>
                  <th className={`${th} text-start`}>{t('report.by')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {r.data.rows.map((x, i) => (
                  <tr key={i}>
                    <td className="whitespace-nowrap px-3 py-2 text-stone-600">{fmtTime(x.at)}</td>
                    <td className="whitespace-nowrap px-3 py-2">{t(`report.kind.${x.kind}` as TKey)}</td>
                    <td className="px-3 py-2">
                      <span className="font-num">{x.ref}</span>
                      {x.table_label && <span className="text-stone-500"> · {t('common.table')} {x.table_label}</span>}
                      {x.item && <div className="text-xs text-stone-500">{x.item}</div>}
                    </td>
                    <td className="px-3 py-2 text-end">
                      <Money paisa={x.amount} />
                    </td>
                    <td className="px-3 py-2">{x.reason}</td>
                    <td className="whitespace-nowrap px-3 py-2">{x.by_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </Frame>
  );
}
