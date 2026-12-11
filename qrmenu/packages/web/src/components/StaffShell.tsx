/** Top bar used by the kitchen, waiter, cashier and admin screens. */
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { useAuth } from '../lib/auth';
import { useI18n, type TKey } from '../lib/i18n';
import type { LiveStatus } from '../lib/live';
import { nativeApp } from '../lib/sound';
import { cx, Icon, LangButton, LiveDot } from './ui';

export function StaffShell({ title, live, actions, children, dark, nav }: { title: ReactNode; live?: LiveStatus; actions?: ReactNode; children: ReactNode; dark?: boolean; nav?: ReactNode }) {
  const { session, logout, can } = useAuth();
  const { t } = useI18n();
  const here = useLocation().pathname;
  const links: { to: string; label: string; show: boolean }[] = [
    { to: '/kitchen', label: t('kitchen.title'), show: can('orders.kitchen_status') },
    { to: '/waiter', label: t('waiter.tables'), show: can('orders.serve') },
    { to: '/cashier', label: t('cashier.title'), show: can('bill.manage') },
    { to: '/admin', label: 'Admin', show: can('menu.edit') },
  ];
  return (
    <div className={cx('flex min-h-full flex-col', dark ? 'bg-stone-900 text-stone-100' : 'bg-stone-100')}>
      <header className={cx('no-print sticky top-0 z-30 flex items-center gap-3 px-4 py-2.5 shadow-sm', dark ? 'bg-stone-950' : 'bg-white')}>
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
        <div className="ms-auto flex items-center gap-2">
          {actions}
          {nativeApp()?.changeServer && (
            <button onClick={() => nativeApp()?.changeServer?.()} className={cx('rounded-xl px-2 py-1.5', dark ? 'hover:bg-stone-800' : 'hover:bg-stone-100')} title={t('staffapp.changeServer')} aria-label={t('staffapp.changeServer')}>
              <Icon name="server" />
            </button>
          )}
          <LangButton className="text-stone-800" />
          {session && (
            <button onClick={logout} className={cx('flex items-center gap-2 rounded-xl px-3 py-1.5 text-sm', dark ? 'hover:bg-stone-800' : 'hover:bg-stone-100')} title={t('common.logout')}>
              <span className="hidden text-start leading-tight sm:block">
                <span className="block font-medium">{session.user.name}</span>
                <span className="block text-xs opacity-60">{t(`role.${session.user.role}` as TKey)}</span>
              </span>
              <Icon name="logout" />
            </button>
          )}
        </div>
      </header>
      <div className="flex-1">{children}</div>
    </div>
  );
}
