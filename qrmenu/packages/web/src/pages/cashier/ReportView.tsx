/** Sales summary + item sales for a range (?day= / ?from=&to= / current day), with CSV for Excel. */
import { useEffect, useState } from 'react';
import { PAYMENT_METHODS, pickLang, type ItemsReport, type SummaryReport } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { downloadFile } from '../../lib/files';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { Button, Card, Icon, Money, Spinner } from '../../components/ui';
import { fmtTime } from '../admin/common';
import { csvName, methodLabel, Row } from './parts';

export function ReportView({ query, tick = 0 }: { query: string; tick?: number }) {
  const { t, lang } = useI18n();
  const token = useAuth().session!.token;
  const [summary, setSummary] = useState<SummaryReport | null>(null);
  const [items, setItems] = useState<ItemsReport | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let stop = false;
    Promise.all([api.get<SummaryReport>(`/reports/summary${query}`, { token }), api.get<ItemsReport>(`/reports/items${query}`, { token })])
      .then(([s, i]) => {
        if (stop) return;
        setSummary(s);
        setItems(i);
        setError(null);
      })
      .catch((e) => !stop && setError(e));
    return () => {
      stop = true;
    };
  }, [query, token, tick]);

  const csv = async (kind: 'summary' | 'items') => {
    try {
      await downloadFile(`/reports/${kind}${query}${query ? '&' : '?'}format=csv`, token, csvName(kind === 'summary' ? 'sales-summary' : 'item-sales'));
    } catch (e) {
      setError(e);
    }
  };

  if (error && !summary) return <Card className="p-8 text-center text-stone-600">{errorText(t, error)}</Card>;
  if (!summary || !items) return <div className="flex justify-center p-10"><Spinner className="h-7 w-7 text-brand-600" /></div>;
  const s = summary.totals;
  const tiles: { key: TKey; value: React.ReactNode }[] = [
    { key: 'report.netSales', value: <Money paisa={s.total} /> },
    { key: 'report.bills', value: s.bills },
    { key: 'report.avg', value: <Money paisa={s.average_bill} /> },
    { key: 'report.orders', value: s.orders },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((x) => (
          <Card key={x.key} className="p-4">
            <div className="font-num text-2xl font-semibold">{x.value}</div>
            <div className="text-sm text-stone-500">{t(x.key)}</div>
          </Card>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-4">
          <div className="mb-2 flex items-center gap-2">
            <h3 className="font-semibold">{t('report.netSales')}</h3>
            <Button size="sm" variant="secondary" className="ms-auto" onClick={() => csv('summary')}>
              <Icon name="list" className="h-4 w-4" />
              {t('report.csv')}
            </Button>
          </div>
          <Row label={t('report.gross')}>
            <Money paisa={s.subtotal} />
          </Row>
          <Row label={t('bill.discount')}>
            − <Money paisa={s.discount} />
          </Row>
          <Row label={t('bill.serviceCharge')}>
            <Money paisa={s.service_charge} />
          </Row>
          <Row label={t('bill.tax')}>
            <Money paisa={s.tax} />
          </Row>
          <Row label={t('bill.rounding')} muted>
            <Money paisa={s.rounding} />
          </Row>
          <div className="my-1 border-t border-stone-200" />
          <Row label={t('report.netSales')} strong>
            <Money paisa={s.total} />
          </Row>
          <div className="mt-3 space-y-0.5 text-sm text-stone-600">
            <Row label={t('report.cancelled')}>
              {s.cancelled_orders} · <Money paisa={s.cancelled_amount} />
            </Row>
            <Row label={t('report.voidBills')}>{s.void_bills}</Row>
            {s.unpaid_bills > 0 && (
              <Row label={t('report.unpaid')}>
                {s.unpaid_bills} · <Money paisa={s.unpaid_amount} />
              </Row>
            )}
            {s.first_bill_no !== null && (
              <Row label={t('cashier.bills')}>
                #{s.first_bill_no} – #{s.last_bill_no}
              </Row>
            )}
          </div>
          <p className="mt-2 text-xs text-stone-500">{t('report.totalsNote')}</p>
        </Card>

        <Card className="p-4">
          <h3 className="mb-2 font-semibold">{t('report.payments')}</h3>
          {PAYMENT_METHODS.map((m) => (
            <Row key={m} label={methodLabel(t, m)}>
              <Money paisa={s.payments[m]} />
            </Row>
          ))}
          <div className="my-1 border-t border-stone-200" />
          <Row label={t('common.total')} strong>
            <Money paisa={s.payments_total} />
          </Row>
          {summary.days.length > 1 && (
            <div className="mt-4">
              <h4 className="mb-1 text-sm font-semibold text-stone-600">{t('report.days')}</h4>
              {summary.days.map((d) => (
                <Row key={d.id} label={`${fmtTime(d.opened_at)} · ${d.bills}`} muted>
                  <Money paisa={d.total} />
                </Row>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Card className="overflow-hidden">
        <div className="flex items-center gap-2 border-b border-stone-100 px-4 py-3">
          <h3 className="font-semibold">{t('report.items')}</h3>
          <Button size="sm" variant="secondary" className="ms-auto" onClick={() => csv('items')}>
            <Icon name="list" className="h-4 w-4" />
            {t('report.csv')}
          </Button>
        </div>
        {items.items.length === 0 ? (
          <p className="p-8 text-center text-stone-500">{t('report.noData')}</p>
        ) : (
          <div className="grid gap-0 lg:grid-cols-[1fr_280px]">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-stone-50 text-xs uppercase text-stone-500">
                  <tr>
                    <th className="px-4 py-2 text-start">{t('bill.item')}</th>
                    <th className="px-2 py-2 text-start">{t('admin.category')}</th>
                    <th className="px-2 py-2 text-end">{t('bill.qty')}</th>
                    <th className="px-4 py-2 text-end">{t('bill.amount')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {items.items.map((i) => (
                    <tr key={`${i.item_id}|${i.name_en}`}>
                      <td className="px-4 py-1.5 font-medium">{pickLang(i.name_en, i.name_ur, lang)}</td>
                      <td className="px-2 py-1.5 text-stone-500">{i.category}</td>
                      <td className="font-num px-2 py-1.5 text-end">{i.qty}</td>
                      <td className="px-4 py-1.5 text-end">
                        <Money paisa={i.amount} />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="font-semibold">
                  <tr>
                    <td className="px-4 py-2">{t('common.total')}</td>
                    <td />
                    <td className="font-num px-2 py-2 text-end">{items.items.reduce((a, i) => a + i.qty, 0)}</td>
                    <td className="px-4 py-2 text-end">
                      <Money paisa={items.total_amount} />
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <div className="border-t border-stone-100 p-4 lg:border-s lg:border-t-0">
              <h4 className="mb-2 text-sm font-semibold text-stone-600">{t('report.categories')}</h4>
              {items.categories.map((c) => (
                <div key={c.category} className="mb-2">
                  <Row label={`${c.category} (${c.qty})`}>
                    <Money paisa={c.amount} />
                  </Row>
                  <div className="h-1.5 rounded-full bg-stone-100">
                    <div className="h-1.5 rounded-full bg-brand-500" style={{ width: `${items.total_amount ? Math.round((c.amount / items.total_amount) * 100) : 0}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
