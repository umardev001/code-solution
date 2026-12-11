import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';

// Fonts are bundled from node_modules into dist/assets: the menu works with no internet.
import '@fontsource/poppins/latin-400.css';
import '@fontsource/poppins/latin-500.css';
import '@fontsource/poppins/latin-600.css';
import '@fontsource/poppins/latin-700.css';
import '@fontsource/noto-nastaliq-urdu/arabic-400.css';
import '@fontsource/noto-nastaliq-urdu/arabic-700.css';
import './index.css';

import { LangProvider } from './lib/i18n';
import { AuthProvider, RequireStaff } from './lib/auth';
import { CustomerMenu } from './pages/customer/CustomerMenu';
import { Login } from './pages/staff/Login';
import { Home } from './pages/staff/Home';
// staff screens load on demand, so a customer's phone downloads only the menu
const KitchenBoard = lazy(() => import('./pages/kitchen/KitchenBoard').then((m) => ({ default: m.KitchenBoard })));
const WaiterScreen = lazy(() => import('./pages/waiter/WaiterScreen').then((m) => ({ default: m.WaiterScreen })));
const CashierScreen = lazy(() => import('./pages/cashier/CashierScreen').then((m) => ({ default: m.CashierScreen })));
const SetupWizard = lazy(() => import('./pages/staff/SetupWizard').then((m) => ({ default: m.SetupWizard })));
const AdminLayout = lazy(() => import('./pages/admin/AdminLayout').then((m) => ({ default: m.AdminLayout })));

function App() {
  return (
    <Suspense fallback={<div className="p-10 text-center text-stone-500">…</div>}>
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/t/:table" element={<CustomerMenu />} />
      <Route path="/login" element={<Login />} />
      <Route path="/setup" element={<SetupWizard />} />
      <Route
        path="/kitchen"
        element={
          <RequireStaff any={['orders.kitchen_status']}>
            <KitchenBoard />
          </RequireStaff>
        }
      />
      <Route
        path="/waiter"
        element={
          <RequireStaff any={['orders.serve', 'orders.approve']}>
            <WaiterScreen />
          </RequireStaff>
        }
      />
      <Route
        path="/cashier"
        element={
          <RequireStaff any={['bill.manage']}>
            <CashierScreen />
          </RequireStaff>
        }
      />
      <Route
        path="/admin/*"
        element={
          <RequireStaff any={['menu.edit', 'tables.manage', 'staff.manage', 'settings.manage', 'system.info', 'reports.all_days']}>
            <AdminLayout />
          </RequireStaff>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LangProvider>
      <AuthProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </AuthProvider>
    </LangProvider>
  </StrictMode>,
);
