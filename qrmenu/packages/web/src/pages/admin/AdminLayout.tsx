/** Admin panel shell: side menu + nested pages. */
import { NavLink, Navigate, Route, Routes } from 'react-router';
import type { Permission } from '@qrmenu/shared';
import { useAuth } from '../../lib/auth';
import { useI18n, type TKey } from '../../lib/i18n';
import { StaffShell } from '../../components/StaffShell';
import { cx, Icon } from '../../components/ui';
import { Dashboard } from './Dashboard';
import { MenuAdmin } from './MenuAdmin';
import { TablesAdmin } from './TablesAdmin';
import { StaffAdmin } from './StaffAdmin';
import { SettingsAdmin } from './SettingsAdmin';
import { SystemAdmin } from './SystemAdmin';
import { PrintersAdmin } from './PrintersAdmin';
import { ReportsAdmin } from './ReportsAdmin';
import { AuditAdmin } from './AuditAdmin';
import { LicenseAdmin } from './LicenseAdmin';
import { SupportAdmin } from './SupportAdmin';

const SECTIONS: { path: string; key: TKey; icon: string; perm: Permission; el: React.ReactNode }[] = [
  { path: '', key: 'admin.dashboard', icon: 'grid', perm: 'orders.view', el: <Dashboard /> },
  { path: 'reports', key: 'admin.reports', icon: 'chart', perm: 'reports.all_days', el: <ReportsAdmin /> },
  { path: 'menu', key: 'admin.menu', icon: 'menu', perm: 'menu.edit', el: <MenuAdmin /> },
  { path: 'tables', key: 'admin.tables', icon: 'qr', perm: 'tables.manage', el: <TablesAdmin /> },
  { path: 'staff', key: 'admin.staff', icon: 'staff', perm: 'staff.manage', el: <StaffAdmin /> },
  { path: 'printers', key: 'admin.printers', icon: 'print', perm: 'settings.manage', el: <PrintersAdmin /> },
  { path: 'settings', key: 'admin.settings', icon: 'settings', perm: 'settings.manage', el: <SettingsAdmin /> },
  { path: 'audit', key: 'admin.audit', icon: 'list', perm: 'audit.view', el: <AuditAdmin /> },
  { path: 'system', key: 'admin.system', icon: 'server', perm: 'system.info', el: <SystemAdmin /> },
  { path: 'license', key: 'lic.title', icon: 'check', perm: 'backup.manage', el: <LicenseAdmin /> },
  { path: 'support', key: 'admin.support', icon: 'help', perm: 'system.info', el: <SupportAdmin /> },
];

export function AdminLayout() {
  const { t } = useI18n();
  const { can } = useAuth();
  const allowed = SECTIONS.filter((s) => can(s.perm));
  return (
    <StaffShell title={t('admin.title')}>
      <div className="mx-auto flex max-w-7xl flex-col gap-4 p-3 md:flex-row md:p-5">
        <nav className="no-print no-scrollbar flex shrink-0 gap-1 overflow-x-auto md:w-52 md:flex-col">
          {allowed.map((s) => (
            <NavLink
              key={s.path}
              to={s.path ? `/admin/${s.path}` : '/admin'}
              end={!s.path}
              className={({ isActive }) => cx('flex shrink-0 items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium', isActive ? 'bg-brand-600 text-white shadow-sm' : 'text-stone-700 hover:bg-white')}
            >
              <Icon name={s.icon} />
              {t(s.key)}
            </NavLink>
          ))}
        </nav>
        <main className="min-w-0 flex-1">
          <Routes>
            {allowed.map((s) => (
              <Route key={s.path} index={!s.path} path={s.path || undefined} element={s.el} />
            ))}
            <Route path="*" element={<Navigate to="/admin" replace />} />
          </Routes>
        </main>
      </div>
    </StaffShell>
  );
}
