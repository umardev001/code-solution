/** Today at a glance: orders, sales so far, busy tables, live order feed. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { BILLABLE_ORDER_STATUSES, pickLang, type BusinessDay, type Order } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useI18n, type TKey } from '../../lib/i18n';
import { orderPlace, useStaffFeed } from '../../lib/staffFeed';
import { Badge, Card, Icon, LiveDot, Money } from '../../components/ui';
import { fmtTime, PageTitle } from './common';

export function Dashboard() {
  const { t, lang } = useI18n();
  const { session, can } = useAuth();
  const [defaultPin, setDefaultPin] = useState(false);
  const feed = useStaffFeed({ statuses: 'pending_approval,new,preparing,ready,served,rejected,cancelled', tables: can('tables.view') });

  useEffect(() => {
    api
      .get<{ pin_is_default: boolean }>('/auth/me', { token: session!.token })
      .then((r) => setDefaultPin(r.pin_is_default))
      .catch(() => undefined);
  }, [session]);

  // sales = paid bills of the open business day (refreshed when a bill changes)
  const [day, setDay] = useState<BusinessDay | null>(null);
  const [billTick, setBillTick] = useState(0);
  useEffect(() => {
    if (!can('bill.manage')) return;
    api
      .get<{ day: BusinessDay | null }>('/days/current', { token: session!.token })
      .then((r) => setDay(r.day))
      .catch(() => undefined);
  }, [session, can, billTick, feed.orders.length]);
  useEffect(() => {
    const h = setInterval(() => setBillTick((x) => x + 1), 30_000);
    return () => clearInterval(h);
  }, []);
  const billable = feed.orders.filter((o) => BILLABLE_ORDER_STATUSES.includes(o.status));
  const sales = day?.totals.total ?? 0;
  const active = feed.orders.filter((o) => ['pending_approval', 'new', 'preparing', 'ready'].includes(o.status)).length;
  const busy = feed.tables.filter((x) => x.status !== 'free').length;
  const recent = [...feed.orders].sort((a, b) => b.created_at - a.created_at).slice(0, 12);

  const stats: { key: TKey; value: React.ReactNode; icon: string; color: string }[] = [
    { key: 'admin.ordersToday', value: billable.length, icon: 'receipt', color: 'bg-sky-100 text-sky-700' },
    { key: 'admin.salesToday', value: <Money paisa={sales} />, icon: 'chart', color: 'bg-emerald-100 text-emerald-700' },
    { key: 'admin.activeOrders', value: active, icon: 'fire', color: 'bg-brand-100 text-brand-700' },
    { key: 'admin.busyTables', value: `${busy} / ${feed.tables.length}`, icon: 'grid', color: 'bg-violet-100 text-violet-700' },
  ];

  return (
    <div>
      <PageTitle actions={<LiveDot status={feed.live} />}>{t('admin.dashboard')}</PageTitle>
      {defaultPin && (
        <div className="mb-4 rounded-2xl bg-amber-50 p-4 text-amber-900 ring-1 ring-amber-200">
          {t('login.defaultPin')}{' '}
          {can('staff.manage') && (
            <Link to="/admin/staff" className="font-semibold underline">
              {t('admin.staff')}
            </Link>
          )}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((s) => (
          <Card key={s.key} className="p-4">
            <div className={`mb-3 flex h-10 w-10 items-center justify-center rounded-xl ${s.color}`}>
              <Icon name={s.icon} />
            </div>
            <div className="font-num text-2xl font-semibold">{s.value}</div>
            <div className="text-sm text-stone-500">{t(s.key)}</div>
          </Card>
        ))}
      </div>
      <p className="mt-2 text-xs text-stone-500">{t('admin.salesNote')}</p>

      <div className="mt-6 grid gap-4 lg:grid-cols-[1fr_300px]">
        <Card className="overflow-hidden">
          <div className="border-b border-stone-100 px-4 py-3 font-semibold">{t('admin.recentOrders')}</div>
          {recent.length === 0 ? (
            <p className="p-8 text-center text-stone-500">{t('orders.none')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <tbody className="divide-y divide-stone-100">
                  {recent.map((o: Order) => (
                    <tr key={o.id}>
                      <td className="font-num px-4 py-2 font-semibold">#{o.day_no}</td>
                      <td className="px-2 py-2">{orderPlace(o, t)}</td>
                      <td className="max-w-64 truncate px-2 py-2 text-stone-600">{o.items.map((i) => `${i.qty}× ${pickLang(i.name_en, i.name_ur, lang)}`).join(', ')}</td>
                      <td className="px-2 py-2">
                        <Badge color={o.status === 'cancelled' || o.status === 'rejected' ? 'red' : o.status === 'served' ? 'stone' : o.status === 'ready' ? 'green' : 'orange'}>{t(`status.${o.status}` as TKey)}</Badge>
                      </td>
                      <td className="px-2 py-2 text-end">
                        <Money paisa={o.total} />
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 text-end text-xs text-stone-500">{fmtTime(o.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card className="p-4">
          <div className="mb-3 font-semibold">{t('admin.screens')}</div>
          <div className="grid gap-2">
            {[
              ['/kitchen', 'kitchen', 'kitchen.title'],
              ['/waiter', 'grid', 'waiter.tables'],
              ['/cashier', 'receipt', 'admin.cashierScreen'],
              ['/admin/tables', 'print', 'admin.printQr'],
            ].map(([to, icon, key]) => (
              <Link key={to} to={to} className="flex items-center gap-3 rounded-xl bg-stone-50 px-3 py-2.5 text-sm font-medium ring-1 ring-stone-200 hover:bg-brand-50">
                <Icon name={icon} />
                {t(key as TKey)}
              </Link>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
