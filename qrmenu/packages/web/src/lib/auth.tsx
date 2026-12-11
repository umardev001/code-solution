/** Staff login state (token from POST /auth/login, kept in localStorage for 12 hours). */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import type { LoginResponse, Permission, StaffSummary } from '@qrmenu/shared';
import { setUnauthorizedHandler } from './api';

export interface StaffSession {
  token: string;
  user: StaffSummary;
  permissions: Permission[];
  expires_at: number;
}

interface AuthCtx {
  session: StaffSession | null;
  login: (r: LoginResponse) => void;
  logout: () => void;
  can: (p: Permission) => boolean;
}

const Ctx = createContext<AuthCtx | null>(null);
const KEY = 'qrmenu.staff';

function load(): StaffSession | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as StaffSession | null;
    if (s && s.expires_at > Date.now()) return s;
  } catch {
    /* ignore */
  }
  return null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<StaffSession | null>(load);
  const logout = useCallback(() => {
    localStorage.removeItem(KEY);
    setSession(null);
  }, []);
  const login = useCallback((r: LoginResponse) => {
    const s: StaffSession = { token: r.token, user: r.user, permissions: r.permissions, expires_at: r.expires_at };
    localStorage.setItem(KEY, JSON.stringify(s));
    setSession(s);
  }, []);
  useEffect(() => {
    setUnauthorizedHandler(logout);
    return () => setUnauthorizedHandler(null);
  }, [logout]);
  // auto logout when the 12 hour token runs out
  useEffect(() => {
    if (!session) return;
    const ms = session.expires_at - Date.now();
    const t = setTimeout(logout, Math.max(0, Math.min(ms, 2 ** 31 - 1)));
    return () => clearTimeout(t);
  }, [session, logout]);
  const value = useMemo<AuthCtx>(() => ({ session, login, logout, can: (p) => !!session?.permissions.includes(p) }), [session, login, logout]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('AuthProvider missing');
  return c;
}

/** Route guard: staff must be logged in and have one of the permissions. */
export function RequireStaff({ any, children }: { any: Permission[]; children: ReactNode }) {
  const { session } = useAuth();
  const loc = useLocation();
  if (!session || !any.some((p) => session.permissions.includes(p))) {
    const next = encodeURIComponent(loc.pathname + loc.search);
    return <Navigate to={`/login?next=${next}${session ? '&denied=1' : ''}`} replace />;
  }
  return <>{children}</>;
}
