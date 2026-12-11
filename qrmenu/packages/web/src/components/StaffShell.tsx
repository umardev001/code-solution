/** Top bar used by the kitchen, waiter, cashier and admin screens. */
import { useEffect, useState, type ReactNode } from 'react';
import type { UpdateInfo } from '@qrmenu/shared';
import { api } from '../lib/api';
import { useToast } from '../lib/hooks';
import { FeedbackButton } from './FeedbackButton';
import { Link, useLocation } from 'react-router';
import { useAuth } from '../lib/auth';
import { useHostStatus } from '../lib/hostStatus';
import { useI18n, type TKey } from '../lib/i18n';
import { useLicense } from '../lib/license';
import type { LiveStatus } from '../lib/live';
import { nativeApp } from '../lib/sound';
import { cx, Icon, LangButton, LiveDot, Toast } from './ui';

export function StaffShell({ title, live, actions, children, dark, nav }: { title: ReactNode; live?: LiveStatus; actions?: ReactNode; children: ReactNode; dark?: boolean; nav?: ReactNode }) {
  const { session, logout, can } = useAuth();
  const { t } = useI18n();
  const here = useLocation().pathname;
  const { toast, show } = useToast();
  const links: { to: string; label: string; show: boolean }[] = [
    { to: '/kitchen', label: t('kitchen.title'), show: can('orders.kitchen_status') },
    { to: '/waiter', label: t('waiter.tables'), show: can('orders.serve') },
    { to: '/cashier', label: t('cashier.title'), show: can('bill.manage') },
    { to: '/admin', label: 'Admin', show: can('menu.edit') },
  ];
  return (
    <div className={cx('flex min-h-full flex-col', dark ? 'bg-stone-900 text-stone-100' : 'bg-stone-100')}>
      <header className={cx('no-print sticky top-0 z-30 flex items-center gap-2 px-3 py-2.5 shadow-sm sm:gap-3 sm:px-4', dark ? 'bg-stone-950' : 'bg-white')}>
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-600 text-white">
          <Icon name="qr" />
        </span>
        <div className="min-w-0 text-lg font-semibold">{title}</div>
        {live && <LiveDot status={live} />}
        <nav className="ms-2 hidden gap-1 md:flex">
          {links
            .filter((l) => l.show && !here.startsWith(l.to))
            .map((l) => (
              <Link key={l.to} to={l.to} className={cx('rounded-lg px-3 py-1.5 text-sm font-medium', dark ? 'text-stone-300 hover:bg-stone-800' : 'text-stone-600 hover:bg-stone-100')}>
                {l.label}
              </Link>
            ))}
        </nav>
        {nav}
        <div className="ms-auto flex items-center gap-1 sm:gap-2">
          {actions}
          {nativeApp()?.changeServer && (
            <button onClick={() => nativeApp()?.changeServer?.()} className={cx('rounded-xl px-2 py-1.5', dark ? 'hover:bg-stone-800' : 'hover:bg-stone-100')} title={t('staffapp.changeServer')} aria-label={t('staffapp.changeServer')}>
              <Icon name="server" />
            </button>
          )}
          {session && <FeedbackButton dark={dark} onSent={show} />}
          <LangButton className="text-stone-800" />
          {session && (
            <button onClick={logout} className={cx('flex items-center gap-2 rounded-xl px-2 py-1.5 text-sm sm:px-3', dark ? 'hover:bg-stone-800' : 'hover:bg-stone-100')} title={t('common.logout')}>
              <span className="hidden text-start leading-tight sm:block">
                <span className="block font-medium">{session.user.name}</span>
                <span className="block text-xs opacity-60">{t(`role.${session.user.role}` as TKey)}</span>
              </span>
              <Icon name="logout" />
            </button>
          )}
        </div>
      </header>
      <Toast toast={toast} />
      <HostWarning />
      <LicenseBanner />
      <UpdateBanner />
      <div className="flex-1">{children}</div>
    </div>
  );
}

/** Android host: the server phone's battery is low or its IP changed (spec Section 8). */
function HostWarning() {
  const host = useHostStatus();
  const { t } = useI18n();
  if (!host) return null;
  const lines: string[] = [];
  if (host.battery_low) lines.push(t('host.batteryLow', { pct: String(host.battery_pct ?? '?') }));
  if (host.ip_changed) lines.push(t('host.ipChanged', { ip: host.ip_addresses[0] ?? '?', old: host.previous_ip ?? '?' }));
  if (!host.wifi_connected) lines.push(t('host.noWifi'));
  if (lines.length === 0) return null;
  return (
    <div role="alert" className="no-print sticky top-[52px] z-20 bg-red-600 px-4 py-2 text-sm font-semibold text-white shadow">
      {lines.map((l) => (
        <p key={l}>⚠ {l}</p>
      ))}
    </div>
  );
}

/** Trial days left / license ending / over (spec Phase 5: licensing + trial). */
function LicenseBanner() {
  const { session, can } = useAuth();
  const lic = useLicense(session?.token ?? null);
  const { t } = useI18n();
  if (!lic) return null;
  const owner = can('backup.manage');
  let text: string | null = null;
  let red = false;
  if (!lic.can_order) {
    text = t('lic.bannerExpired');
    red = true;
  } else if (lic.status === 'trial' && lic.days_left !== null) {
    text = t(owner ? 'lic.bannerTrialOwner' : 'lic.bannerTrial', { n: lic.days_left });
    red = lic.days_left <= 3;
  } else if (lic.status === 'active' && lic.days_left !== null && lic.days_left <= 14) {
    text = t('lic.bannerEnding', { n: lic.days_left });
  }
  if (!text) return null;
  return (
    <div role={red ? 'alert' : 'status'} className={cx('no-print flex items-center gap-3 px-4 py-1.5 text-sm font-medium', red ? 'bg-red-600 text-white' : 'bg-amber-100 text-amber-950')}>
      <span className="min-w-0 flex-1">{text}</span>
      {owner && (
        <Link to="/admin/license" className={cx('shrink-0 rounded-lg px-2 py-0.5 font-semibold underline', red ? 'hover:bg-red-700' : 'hover:bg-amber-200')}>
          {t('lic.title')} →
        </Link>
      )}
    </div>
  );
}

/** Owner: "New version available" (Phase 6). Asks the server, which answers from its cache (checked at most every 6 hours, only with internet). */
function UpdateBanner() {
  const { session, can } = useAuth();
  const { t } = useI18n();
  const here = useLocation().pathname;
  const owner = can('system.info');
  const [latest, setLatest] = useState<string | null>(null);
  useEffect(() => {
    if (!owner || !session) return;
    let gone = false;
    api
      .get<UpdateInfo>('/admin/update', { token: session.token })
      .then((u) => !gone && setLatest(u.available ? u.latest : null))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [owner, session]);
  if (!latest || !here.startsWith('/admin') || here.startsWith('/admin/support')) return null;
  return (
    <div role="status" className="no-print flex items-center gap-3 bg-emerald-50 px-4 py-1.5 text-sm font-medium text-emerald-900">
      <span className="min-w-0 flex-1">{t('update.banner', { v: latest })}</span>
      <Link to="/admin/support" className="shrink-0 rounded-lg px-2 py-0.5 font-semibold underline hover:bg-emerald-100">
        {t('update.bannerLink')} →
      </Link>
    </div>
  );
}
