import { useEffect, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { formatMoney } from '@qrmenu/shared';
import { useI18n } from '../lib/i18n';
import type { LiveStatus } from '../lib/live';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dangerGhost' | 'success' | 'dark';
const variants: Record<Variant, string> = {
  primary: 'bg-brand-600 text-white hover:bg-brand-700 active:bg-brand-800 shadow-sm',
  secondary: 'bg-white text-stone-800 ring-1 ring-stone-300 hover:bg-stone-50',
  ghost: 'text-stone-700 hover:bg-stone-200/60',
  danger: 'bg-red-600 text-white hover:bg-red-700',
  dangerGhost: 'text-red-700 hover:bg-red-50',
  success: 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm',
  dark: 'bg-stone-900 text-white hover:bg-stone-800',
};

export function Button({ variant = 'primary', size = 'md', className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg' }) {
  const sizes = { sm: 'px-3 py-1.5 text-sm', md: 'px-4 py-2.5', lg: 'px-5 py-3.5 text-lg' };
  return (
    <button
      {...rest}
      className={cx('inline-flex items-center justify-center gap-2 rounded-xl font-medium transition disabled:opacity-50', variants[variant], sizes[size], className)}
    />
  );
}

export function Money({ paisa, currency = 'Rs', className }: { paisa: number; currency?: string; className?: string }) {
  return <span className={cx('font-num whitespace-nowrap', className)}>{formatMoney(paisa, currency)}</span>;
}

export function Badge({ children, color = 'stone', className }: { children: ReactNode; color?: 'stone' | 'red' | 'green' | 'amber' | 'blue' | 'orange' | 'violet'; className?: string }) {
  const colors = {
    stone: 'bg-stone-200 text-stone-700',
    red: 'bg-red-100 text-red-700',
    green: 'bg-emerald-100 text-emerald-700',
    amber: 'bg-amber-100 text-amber-800',
    blue: 'bg-sky-100 text-sky-800',
    orange: 'bg-brand-100 text-brand-800',
    violet: 'bg-violet-100 text-violet-800',
  };
  return <span className={cx('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium', colors[color], className)}>{children}</span>;
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('rounded-2xl bg-white shadow-sm ring-1 ring-stone-200', className)}>{children}</div>;
}

/** Bottom sheet on phones, centered dialog on big screens. */
export function Sheet({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/45" onClick={onClose} />
      <div className={cx('animate-pop relative flex max-h-[92vh] w-full flex-col rounded-t-3xl bg-white text-stone-900 shadow-xl sm:rounded-3xl', wide ? 'sm:max-w-3xl' : 'sm:max-w-lg')}>
        {title !== undefined && (
          <div className="flex items-center justify-between gap-3 border-b border-stone-100 px-5 py-4">
            <div className="text-lg font-semibold">{title}</div>
            <button onClick={onClose} className="rounded-full p-2 text-stone-500 hover:bg-stone-100" aria-label="close">
              <Icon name="x" />
            </button>
          </div>
        )}
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="border-t border-stone-100 px-5 py-4">{footer}</div>}
      </div>
    </div>
  );
}

export function Field({ label, children, hint }: { label: ReactNode; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-stone-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-stone-500">{hint}</span>}
    </label>
  );
}

const inputCls = 'w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-200';
export const Input = (p: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={cx(inputCls, p.className)} />;
export const Textarea = (p: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...p} className={cx(inputCls, p.className)} />;
export const Select = (p: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={cx(inputCls, p.className)} />;

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean }) {
  return (
    <label className={cx('inline-flex items-center gap-3', disabled ? 'opacity-50' : 'cursor-pointer')}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx('relative h-6 w-11 shrink-0 rounded-full transition', checked ? 'bg-emerald-500' : 'bg-stone-300')}
      >
        <span className={cx('absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all', checked ? 'start-[22px]' : 'start-0.5')} />
      </button>
      {label && <span className="text-sm">{label}</span>}
    </label>
  );
}

export function Stepper({ value, onChange, min = 0, max = 99, size = 'md' }: { value: number; onChange: (v: number) => void; min?: number; max?: number; size?: 'sm' | 'md' }) {
  const b = size === 'sm' ? 'h-8 w-8' : 'h-10 w-10';
  return (
    <div className="inline-flex items-center gap-1 rounded-full bg-stone-100 p-1">
      <button type="button" className={cx(b, 'rounded-full bg-white text-lg font-semibold shadow-sm disabled:opacity-40')} disabled={value <= min} onClick={() => onChange(value - 1)} aria-label="minus">
        −
      </button>
      <span className="font-num min-w-8 text-center font-semibold">{value}</span>
      <button type="button" className={cx(b, 'rounded-full bg-white text-lg font-semibold shadow-sm disabled:opacity-40')} disabled={value >= max} onClick={() => onChange(value + 1)} aria-label="plus">
        +
      </button>
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <span className={cx('inline-block h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent', className)} />;
}

export function LiveDot({ status }: { status: LiveStatus }) {
  const { t } = useI18n();
  const online = status === 'online';
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium', online ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800')}>
      <span className={cx('h-2 w-2 rounded-full', online ? 'bg-emerald-500' : 'animate-pulse bg-amber-500')} />
      {online ? t('common.online') : t('common.offline')}
    </span>
  );
}

export function LangButton({ className }: { className?: string }) {
  const { t, toggle, lang } = useI18n();
  return (
    <button onClick={toggle} className={cx('rounded-full bg-white/90 px-3 py-1.5 text-sm font-medium ring-1 ring-stone-300 hover:bg-white', lang === 'en' ? 'font-urdu' : 'font-sans', className)}>
      {t('lang.toggle')}
    </button>
  );
}

export function Toast({ toast }: { toast: { text: string; kind: 'ok' | 'error' } | null }) {
  if (!toast) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-4 z-[60] flex justify-center px-4">
      <div className={cx('animate-pop rounded-2xl px-4 py-3 text-sm font-medium text-white shadow-lg', toast.kind === 'ok' ? 'bg-emerald-600' : 'bg-red-600')}>{toast.text}</div>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-2xl border-2 border-dashed border-stone-300 p-8 text-center text-stone-500">{children}</div>;
}

/** Inline SVG icons (no icon font / CDN). */
const paths: Record<string, string> = {
  x: 'M6 6l12 12M18 6L6 18',
  bell: 'M15 17h5l-1.4-1.4A2 2 0 0118 14.2V11a6 6 0 10-12 0v3.2a2 2 0 01-.6 1.4L4 17h5m6 0a3 3 0 11-6 0',
  cart: 'M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.3 2.3c-.6.6-.2 1.7.7 1.7H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z',
  search: 'M21 21l-4.3-4.3M10 17a7 7 0 110-14 7 7 0 010 14z',
  receipt: 'M9 14l2 2 4-4M7 3h10a1 1 0 011 1v17l-3-2-3 2-3-2-3 2V4a1 1 0 011-1z',
  water: 'M12 3s6 6.5 6 11a6 6 0 01-12 0c0-4.5 6-11 6-11z',
  user: 'M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z',
  check: 'M5 13l4 4L19 7',
  clock: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z',
  fire: 'M12 3c1 3 4 5 4 9a4 4 0 01-8 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 0-8z',
  sound: 'M11 5L6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 010 7M19 5a10 10 0 010 14',
  mute: 'M11 5L6 9H2v6h4l5 4V5zM23 9l-6 6M17 9l6 6',
  plus: 'M12 5v14M5 12h14',
  logout: 'M17 16l4-4-4-4M21 12H9M13 16v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  list: 'M4 6h16M4 12h16M4 18h16',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2z',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 01-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 010-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 014 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 010 4h-.1a1.7 1.7 0 00-1.5 1z',
  staff: 'M17 20h5v-2a3 3 0 00-5.4-1.8M17 20H7m10 0v-2c0-.7-.1-1.3-.4-1.8M7 20H2v-2a3 3 0 015.4-1.8M7 20v-2c0-.7.1-1.3.4-1.8m0 0a5 5 0 019.2 0M15 7a3 3 0 11-6 0 3 3 0 016 0z',
  menu: 'M4 6h16M4 10h16M4 14h10M4 18h7',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  server: 'M4 5h16v6H4zM4 13h16v6H4zM8 8h.01M8 16h.01',
  kitchen: 'M6 13.9A4 4 0 018 6a5 5 0 019.6 1.2A3.5 3.5 0 0118 14H6zM6 14v6h12v-6',
  image: 'M4 16l4.6-4.6a2 2 0 012.8 0L16 16m-2-2l1.6-1.6a2 2 0 012.8 0L20 14M14 8h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z',
  print: 'M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2M6 14h12v8H6z',
  refresh: 'M4 4v5h5M20 20v-5h-5M5 9a8 8 0 0113.7-3.7L20 7M19 15a8 8 0 01-13.7 3.7L4 17',
  download: 'M12 3v12M7 10l5 5 5-5M4 19h16',
  help: 'M9.1 9a3 3 0 015.8 1c0 2-3 3-3 3M12 17h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
  chat: 'M8 10h8M8 14h5M21 12a9 9 0 01-13.4 7.8L3 21l1.2-4.6A9 9 0 1121 12z',
};

export function Icon({ name, className }: { name: keyof typeof paths | string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={cx('h-5 w-5 shrink-0', className)} aria-hidden="true">
      <path d={paths[name] ?? paths.x} />
    </svg>
  );
}

/** Placeholder tile for items without a photo. */
export function FoodTile({ name, className }: { name: string; className?: string }) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return (
    <div className={cx('flex items-center justify-center text-3xl font-semibold text-white/95', className)} style={{ background: `linear-gradient(135deg, hsl(${h} 70% 55%), hsl(${(h + 40) % 360} 75% 40%))` }}>
      {name.trim().charAt(0).toUpperCase()}
    </div>
  );
}
