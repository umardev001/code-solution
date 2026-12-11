/** Audit log viewer (Manager+): who cancelled, discounted, voided, deleted or changed a price. Read only. */
import { useCallback, useEffect, useState } from 'react';
import type { AuditEntry, StaffSummary } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { Button, Card, Input, Money, Select, Spinner } from '../../components/ui';
import { fmtTime, PageTitle, useToken } from './common';

const GROUPS = ['order', 'bill', 'payment', 'item', 'table', 'user', 'settings', 'backup', 'day', 'license'] as const;
/** detail keys that hold paisa */
const MONEY = new Set(['amount', 'from', 'to', 'total', 'old_total', 'new_total', 'discount_amount', 'price', 'paid', 'change', 'closing_cash', 'expected_cash']);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function Detail({ k, v, priceAction }: { k: string; v: unknown; priceAction: boolean }) {
  const money = typeof v === 'number' && (MONEY.has(k) && (priceAction || !['from', 'to'].includes(k)));
  return (
    <span className="me-3 inline-block">
      <span className="text-stone-500">{k.replace(/_/g, ' ')}:</span>{' '}
      {money ? <Money paisa={v as number} /> : <span className="font-medium">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</span>}
    </span>
  );
}

export function AuditAdmin() {
  const { t } = useI18n();
  const token = useToken();
  const [from, setFrom] = useState(iso(new Date(Date.now() - 6 * 86_400_000)));
  const [to, setTo] = useState(iso(new Date()));
  const [userId, setUserId] = useState('');
  const [action, setAction] = useState('');
  const [staff, setStaff] = useState<StaffSummary[]>([]);
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<{ staff: StaffSummary[] }>('/auth/staff')
      .then((r) => setStaff(r.staff))
      .catch(() => undefined);
  }, []);

  const load = useCallback(
    async (before?: string) => {
      setBusy(true);
      const q = new URLSearchParams({ from, to, limit: '100' });
      if (userId) q.set('user_id', userId);
      if (action) q.set('action', action);
      if (before) q.set('before', before);
      try {
        const r = await api.get<{ entries: AuditEntry[]; next_before: string | null }>(`/admin/audit?${q}`, { token });
        setEntries((old) => (before ? [...(old ?? []), ...r.entries] : r.entries));
        setNext(r.next_before);
        setError(null);
      } catch (e) {
        setError(e);
      } finally {
        setBusy(false);
      }
    },
    [from, to, userId, action, token],
  );
  useEffect(() => {
    if (from && to && from <= to) void load();
  }, [load, from, to]);

  return (
    <div>
      <PageTitle>{t('admin.audit')}</PageTitle>
      <p className="mb-3 text-sm text-stone-600">{t('audit.hint')}</p>
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <label>
          <span className="block text-xs text-stone-500">{t('report.from')}</span>
          <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="py-1.5" />
        </label>
        <label>
          <span className="block text-xs text-stone-500">{t('report.to')}</span>
          <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="py-1.5" />
        </label>
        <label>
          <span className="block text-xs text-stone-500">{t('audit.user')}</span>
          <Select value={userId} onChange={(e) => setUserId(e.target.value)} className="py-1.5">
            <option value="">{t('audit.allUsers')}</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </label>
        <label>
          <span className="block text-xs text-stone-500">{t('audit.action')}</span>
          <Select value={action} onChange={(e) => setAction(e.target.value)} className="py-1.5">
            <option value="">{t('audit.allActions')}</option>
            {GROUPS.map((g) => (
              <option key={g} value={`${g}.`}>
                {t(`audit.g.${g}` as TKey)}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <Card className="overflow-hidden">
        {error && !entries ? (
          <p className="p-8 text-center text-stone-600">{errorText(t, error)}</p>
        ) : !entries ? (
          <div className="flex justify-center p-10">
            <Spinner className="h-7 w-7 text-brand-600" />
          </div>
        ) : entries.length === 0 ? (
          <p className="p-8 text-center text-stone-500">{t('audit.none')}</p>
        ) : (
          <ul className="divide-y divide-stone-100">
            {entries.map((e) => (
              <li key={e.id} className="grid gap-1 px-4 py-2.5 text-sm sm:grid-cols-[150px_160px_1fr]">
                <span className="text-stone-500">{fmtTime(e.at)}</span>
                <span>
                  <span className="font-medium">{e.user_name ?? '—'}</span>
                  {e.user_role && <span className="text-xs text-stone-500"> · {t(`role.${e.user_role}` as TKey)}</span>}
                </span>
                <span className="min-w-0">
                  <code className="rounded bg-stone-100 px-1.5 py-0.5 text-xs">{e.action}</code>{' '}
                  <span className="break-words text-stone-800">
                    {Object.entries(e.details)
                      // internal ids (26-letter ULIDs) mean nothing to the owner
                      .filter(([, v]) => !(typeof v === 'string' && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(v)))
                      .map(([k, v]) => (
                      <Detail key={k} k={k} v={v} priceAction={e.action.endsWith('price_change')} />
                    ))}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
        {next && (
          <div className="border-t border-stone-100 p-3 text-center">
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => load(next)}>
              {busy ? <Spinner /> : null} {t('audit.more')}
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
