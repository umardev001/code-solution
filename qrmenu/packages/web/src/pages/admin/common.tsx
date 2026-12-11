import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { rupeesToPaisa } from '@qrmenu/shared';
import { useAuth } from '../../lib/auth';
import { errorText, useI18n } from '../../lib/i18n';
import { Button, Input, Spinner } from '../../components/ui';

export function useToken(): string {
  return useAuth().session!.token;
}

/** Load data once (and again with reload()). */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(fn, deps);
  const reload = useCallback(async () => {
    try {
      setData(await load());
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [load]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { data, error, reload, setData };
}

export function Loading({ error, retry }: { error?: unknown; retry?: () => void }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col items-center gap-3 p-16 text-stone-600">
      {error ? (
        <>
          <p>{errorText(t, error)}</p>
          {retry && <Button onClick={retry}>{t('common.retry')}</Button>}
        </>
      ) : (
        <Spinner className="h-8 w-8 text-brand-600" />
      )}
    </div>
  );
}

export function PageTitle({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-center gap-3">
      <h1 className="text-2xl font-semibold">{children}</h1>
      <div className="ms-auto flex flex-wrap items-center gap-2">{actions}</div>
    </div>
  );
}

/** Rupee text box that stores integer paisa. */
export function MoneyInput({ value, onChange, ...rest }: { value: number; onChange: (paisa: number) => void; id?: string; required?: boolean }) {
  const [text, setText] = useState(() => (value / 100).toString());
  const [bad, setBad] = useState(false);
  useEffect(() => {
    // follow outside changes (e.g. a different item opened)
    setText((old) => {
      try {
        return rupeesToPaisa(old || '0') === value ? old : (value / 100).toString();
      } catch {
        return (value / 100).toString();
      }
    });
  }, [value]);
  return (
    <div className="relative">
      <span className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-sm text-stone-500">Rs</span>
      <Input
        {...rest}
        inputMode="decimal"
        value={text}
        className={`font-num ps-10 ${bad ? 'border-red-500' : ''}`}
        onChange={(e) => {
          const v = e.target.value.replace(/,/g, '');
          setText(v);
          try {
            const p = rupeesToPaisa(v || '0');
            if (p < 0) throw new Error('neg');
            setBad(false);
            onChange(p);
          } catch {
            setBad(true);
          }
        }}
      />
    </div>
  );
}

export function fmtTime(ms: number): string {
  return new Date(ms).toLocaleString('en-PK', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}
