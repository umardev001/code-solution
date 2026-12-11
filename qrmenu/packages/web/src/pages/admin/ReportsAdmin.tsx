/** Reports for the owner / manager: today, one past business day (Z-report) or a date range; CSV for Excel. */
import { useState } from 'react';
import type { BusinessDay } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { useI18n, type TKey } from '../../lib/i18n';
import { Badge, Button, Card, Icon, Input, Money, cx } from '../../components/ui';
import { ReportView } from '../cashier/ReportView';
import { fmtTime, Loading, PageTitle, useLoad, useToken } from './common';
import { CancellationsReportView, HourlyReportView, StaffReportView } from './MoreReports';

type View = 'summary' | 'hourly' | 'staff' | 'cancellations';
const VIEWS: View[] = ['summary', 'hourly', 'staff', 'cancellations'];

type Mode = 'today' | 'day' | 'range';
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function ReportsAdmin() {
  const { t } = useI18n();
  const token = useToken();
  const [mode, setMode] = useState<Mode>('today');
  const [dayId, setDayId] = useState<string | null>(null);
  const today = iso(new Date());
  const [from, setFrom] = useState(iso(new Date(Date.now() - 6 * 86_400_000)));
  const [to, setTo] = useState(today);
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [view, setView] = useState<View>('summary');
  const days = useLoad(() => api.get<{ days: BusinessDay[] }>('/days?limit=90', { token }).then((r) => r.days), [token]);

  const query = mode === 'today' ? '' : mode === 'day' ? (dayId ? `?day=${dayId}` : null) : range ? `?from=${range.from}&to=${range.to}` : null;

  return (
    <div>
      <PageTitle
        actions={
          <Button size="sm" variant="secondary" className="no-print" onClick={() => window.print()}>
            <Icon name="print" className="h-4 w-4" />
            {t('report.print')}
          </Button>
        }
      >
        {t('admin.reports')}
      </PageTitle>
      <div className="no-print no-scrollbar mb-3 flex gap-1 overflow-x-auto border-b border-stone-200">
        {VIEWS.map((v) => (
          <button
            key={v}
            onClick={() => setView(v)}
            className={cx('-mb-px shrink-0 border-b-2 px-4 py-2 text-sm font-medium', view === v ? 'border-brand-600 text-brand-800' : 'border-transparent text-stone-600 hover:text-stone-900')}
          >
            {t(`report.tab.${v}` as TKey)}
          </button>
        ))}
      </div>
      <div className="no-print mb-4 flex flex-wrap items-end gap-2">
        {(['today', 'day', 'range'] as const).map((m) => (
          <button key={m} onClick={() => setMode(m)} className={cx('rounded-full px-4 py-1.5 text-sm font-medium', mode === m ? 'bg-stone-900 text-white' : 'bg-white ring-1 ring-stone-300')}>
            {t((m === 'today' ? 'report.today' : m === 'day' ? 'report.pickDay' : 'report.range') as TKey)}
          </button>
        ))}
        {mode === 'range' && (
          <div className="flex flex-wrap items-end gap-2">
            <label>
              <span className="block text-xs text-stone-500">{t('report.from')}</span>
              <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="py-1.5" />
            </label>
            <label>
              <span className="block text-xs text-stone-500">{t('report.to')}</span>
              <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="py-1.5" />
            </label>
            <Button size="sm" disabled={!from || !to || from > to} onClick={() => setRange({ from, to })}>
              {t('common.search')}
            </Button>
          </div>
        )}
      </div>

      {mode === 'day' && (
        <Card className="mb-4 overflow-hidden">
          <div className="border-b border-stone-100 px-4 py-3 font-semibold">{t('report.days')}</div>
          {!days.data ? (
            <Loading error={days.error} retry={days.reload} />
          ) : (
            <div className="max-h-72 overflow-y-auto">
              <table className="w-full text-sm">
                <tbody className="divide-y divide-stone-100">
                  {days.data.map((d) => (
                    <tr key={d.id} onClick={() => setDayId(d.id)} className={cx('cursor-pointer hover:bg-brand-50', dayId === d.id && 'bg-brand-50')}>
                      <td className="px-4 py-2">{fmtTime(d.opened_at)}</td>
                      <td className="px-2 py-2">{d.closed_at ? <span className="text-stone-500">{fmtTime(d.closed_at)}</span> : <Badge color="green">{t('common.online')}</Badge>}</td>
                      <td className="font-num px-2 py-2 text-end">{d.totals.bills}</td>
                      <td className="px-2 py-2 text-end">
                        <Money paisa={d.totals.total} />
                      </td>
                      <td className="px-4 py-2 text-end">
                        {d.totals.cash_difference !== null && d.totals.cash_difference !== 0 && (
                          <span className={d.totals.cash_difference < 0 ? 'text-red-700' : 'text-amber-700'}>
                            <Money paisa={d.totals.cash_difference} />
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {query === null ? null : view === 'summary' ? (
        <ReportView query={query} />
      ) : view === 'hourly' ? (
        <HourlyReportView query={query} />
      ) : view === 'staff' ? (
        <StaffReportView query={query} />
      ) : (
        <CancellationsReportView query={query} />
      )}
    </div>
  );
}
