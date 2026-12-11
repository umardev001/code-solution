/** Staff PIN login: tap your name, type your PIN (spec Section 4). */
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { homeRouteOf, type LoginResponse, type StaffSummary } from '@qrmenu/shared';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { Button, cx, Icon, LangButton, Spinner } from '../../components/ui';
import { useSetupRedirect } from '../../lib/setup';

const ROLE_COLORS: Record<string, string> = {
  owner: 'bg-stone-900 text-white',
  manager: 'bg-sky-600 text-white',
  cashier: 'bg-emerald-600 text-white',
  waiter: 'bg-brand-600 text-white',
  kitchen: 'bg-red-600 text-white',
};

export function Login() {
  useSetupRedirect();
  const { t } = useI18n();
  const { login, session, logout } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const next = params.get('next');
  const denied = params.get('denied') === '1';
  const [staff, setStaff] = useState<StaffSummary[] | null>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const [who, setWho] = useState<StaffSummary | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api
      .get<{ staff: StaffSummary[] }>('/auth/staff')
      .then((r) => {
        setStaff(r.staff);
        setLoadErr(null);
      })
      .catch(setLoadErr);
  useEffect(() => {
    load();
  }, []);

  const submit = async (value: string) => {
    if (!who || value.length < 4) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<LoginResponse>('/auth/login', { user_id: who.id, pin: value });
      login(r);
      const target = next && next.startsWith('/') && !next.startsWith('//') ? next : homeRouteOf(r.user.role);
      nav(target, { replace: true });
    } catch (e) {
      const err = e as ApiError;
      if (err.code === 'INVALID_PIN') setError(t('login.wrong', { n: (err.details as { attempts_left?: number })?.attempts_left ?? '?' }));
      else if (err.code === 'USER_LOCKED') setError(t('login.locked'));
      else setError(errorText(t, e));
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  const press = (d: string) => {
    if (busy) return;
    setError(null);
    const v = (pin + d).slice(0, 6);
    setPin(v);
  };

  // keyboard support on desktops
  useEffect(() => {
    if (!who) return;
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1));
      else if (e.key === 'Enter') submit(pin);
      else if (e.key === 'Escape') setWho(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div className="flex min-h-full flex-col items-center bg-gradient-to-br from-stone-900 via-stone-800 to-brand-900 px-4 py-8 text-white">
      <div className="flex w-full max-w-3xl items-center justify-between">
        <div className="flex items-center gap-2 text-lg font-semibold">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-600">
            <Icon name="qr" />
          </span>
          IronicXsoft QR Menu
        </div>
        <LangButton className="text-stone-800" />
      </div>

      <h1 className="mt-10 text-3xl font-semibold">{t('login.title')}</h1>
      {session && (
        <div className="mt-4 flex items-center gap-3 rounded-2xl bg-white/10 px-4 py-2 text-sm">
          {denied ? 'This screen needs a different role.' : `${session.user.name} (${t(`role.${session.user.role}` as TKey)})`}
          <Button size="sm" variant="secondary" onClick={logout}>
            {t('common.logout')}
          </Button>
        </div>
      )}

      {!who ? (
        <div className="mt-8 w-full max-w-3xl">
          <p className="mb-4 text-center text-white/70">{t('login.who')}</p>
          {!staff ? (
            <div className="flex justify-center">{loadErr ? <Button onClick={load}>{t('common.retry')}</Button> : <Spinner className="h-8 w-8" />}</div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
              {staff.map((s) => (
                <button key={s.id} onClick={() => setWho(s)} className="flex flex-col items-center gap-2 rounded-3xl bg-white/10 p-5 transition hover:bg-white/20">
                  <span className={cx('flex h-14 w-14 items-center justify-center rounded-full text-xl font-semibold', ROLE_COLORS[s.role])}>{s.name.charAt(0).toUpperCase()}</span>
                  <span className="font-medium">{s.name}</span>
                  <span className="text-xs text-white/60">{t(`role.${s.role}` as TKey)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="mt-8 w-full max-w-xs">
          <button onClick={() => (setWho(null), setPin(''), setError(null))} className="mb-4 flex items-center gap-2 text-sm text-white/70 hover:text-white">
            ← {t('common.back')}
          </button>
          <div className="text-center">
            <span className={cx('mx-auto flex h-16 w-16 items-center justify-center rounded-full text-2xl font-semibold', ROLE_COLORS[who.role])}>{who.name.charAt(0).toUpperCase()}</span>
            <div className="mt-2 text-xl font-semibold">{who.name}</div>
            <div className="text-sm text-white/60">{t('login.pin')}</div>
          </div>
          <div className="my-5 flex justify-center gap-3" aria-label="pin">
            {Array.from({ length: Math.max(4, pin.length) }).map((_, i) => (
              <span key={i} className={cx('h-4 w-4 rounded-full', i < pin.length ? 'bg-brand-500' : 'bg-white/25')} />
            ))}
          </div>
          <p className="min-h-6 text-center text-sm text-red-300">{error}</p>
          <div className="mt-2 grid grid-cols-3 gap-3">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
              <PadKey key={d} onClick={() => press(d)}>
                {d}
              </PadKey>
            ))}
            <PadKey onClick={() => setPin((p) => p.slice(0, -1))} aria-label="backspace">
              ⌫
            </PadKey>
            <PadKey onClick={() => press('0')}>0</PadKey>
            <PadKey onClick={() => submit(pin)} className="bg-brand-600 hover:bg-brand-700" disabled={pin.length < 4 || busy} aria-label="ok">
              {busy ? <Spinner /> : <Icon name="check" />}
            </PadKey>
          </div>
        </div>
      )}
    </div>
  );
}

function PadKey({ className, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...p} className={cx('font-num flex h-16 items-center justify-center rounded-2xl bg-white/10 text-2xl font-medium transition hover:bg-white/20 active:scale-95 disabled:opacity-40', className)} />;
}
