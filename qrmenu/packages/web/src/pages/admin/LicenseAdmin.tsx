/**
 * Owner: trial / license state, the device code to send to IronicXsoft, and offline activation
 * of a license key (the Ed25519 signature is checked on the server with the public key inside the app).
 */
import { useState } from 'react';
import type { AdminLicense } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { setLicense } from '../../lib/license';
import { Badge, Button, Card, Textarea } from '../../components/ui';
import { Loading, PageTitle, useLoad, useToken } from './common';

const fmtDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

export function LicenseAdmin() {
  const { t } = useI18n();
  const token = useToken();
  const lic = useLoad(() => api.get<AdminLicense>('/admin/license', { token }), [token]);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState(false);

  if (!lic.data) return <Loading error={lic.error} retry={lic.reload} />;
  const l = lic.data;

  const activate = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.post<AdminLicense>('/admin/license', { key: key.trim() }, { token });
      lic.setData(r);
      setLicense(r);
      setKey('');
      setMsg({ ok: true, text: t('lic.activated') });
    } catch (e) {
      setMsg({ ok: false, text: errorText(t, e) });
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(l.device_code);
    } catch {
      // http:// pages on a phone have no clipboard API: select the text instead
      const el = document.getElementById('device-code');
      if (el) window.getSelection()?.selectAllChildren(el);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const color = l.status === 'active' ? 'green' : l.status === 'trial' ? 'amber' : 'red';
  const rows: [TKey, React.ReactNode][] = [
    [
      'lic.edition',
      l.edition ? (
        <span className="uppercase">{l.edition}</span>
      ) : (
        '—'
      ),
    ],
    [
      'lic.tables',
      <span className="font-num">
        {l.tables_used} / {l.tables_limit ?? t('lic.noLimit')}
      </span>,
    ],
  ];
  if (l.customer) rows.push(['lic.customer', l.customer]);
  if (l.license_id) rows.push(['lic.licenseId', <span className="font-num">{l.license_id}</span>]);

  return (
    <div className="max-w-2xl space-y-4">
      <PageTitle>{t('lic.title')}</PageTitle>
      <Card className="p-5">
        <div className="flex flex-wrap items-center gap-3">
          <Badge color={color}>{t(`lic.status.${l.status}` as TKey)}</Badge>
          <span className="text-lg font-semibold">
            {l.days_left === null ? t('lic.lifetime') : t('lic.daysLeft', { n: l.days_left })}
          </span>
          {(l.expires_at ?? l.trial_ends_at) && <span className="text-sm text-stone-500">{t('lic.until', { date: fmtDate((l.expires_at ?? l.trial_ends_at)!) })}</span>}
        </div>
        {!l.can_order && <p className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">{t('lic.expiredNote')}</p>}
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-stone-500">{t(k)}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <Card className="p-5">
        <h3 className="mb-1 font-semibold">{t('lic.deviceCode')}</h3>
        <p className="mb-3 text-sm text-stone-600">{t('lic.deviceHint')}</p>
        <div className="flex items-center gap-2">
          <code id="device-code" dir="ltr" className="font-num select-all rounded-xl bg-stone-900 px-4 py-2.5 text-lg tracking-wider text-white">
            {l.device_code}
          </code>
          <Button variant="secondary" onClick={copy}>
            {copied ? t('lic.copied') : t('lic.copy')}
          </Button>
        </div>
      </Card>

      <Card className="p-5">
        <h3 className="mb-2 font-semibold">{t('lic.key')}</h3>
        {!l.key_configured && <p className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{t('lic.noKey')}</p>}
        <Textarea dir="ltr" rows={4} className="font-mono text-xs" placeholder="QRM1.…" value={key} onChange={(e) => setKey(e.target.value)} spellCheck={false} />
        {msg && <p className={`mt-2 text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`}>{msg.text}</p>}
        <Button className="mt-3" disabled={busy || key.trim().length < 20} onClick={activate}>
          {t('lic.activate')}
        </Button>
      </Card>
    </div>
  );
}
