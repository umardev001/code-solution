/**
 * Phase 6 (spec "Selling → Support"): app version, license, device code, server IP, last errors,
 * staff feedback, the update check and "Export logs" (a zip to send on WhatsApp).
 */
import { useState } from 'react';
import type { Backup, SupportInfo, UpdateInfo } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { downloadFile } from '../../lib/files';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { useToast } from '../../lib/hooks';
import { Badge, Button, Card, Icon, Spinner, Toast } from '../../components/ui';
import { fmtTime, Loading, PageTitle, useLoad, useToken } from './common';

const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function SupportAdmin() {
  const { t } = useI18n();
  const token = useToken();
  const { toast, show } = useToast(5000);
  const info = useLoad(() => api.get<SupportInfo>('/admin/support', { token }), [token]);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  if (!info.data) return <Loading error={info.error} retry={info.reload} />;
  const d = info.data;
  const up = `${Math.floor(d.uptime_s / 86400) ? `${Math.floor(d.uptime_s / 86400)}d ` : ''}${Math.floor((d.uptime_s % 86400) / 3600)}h ${Math.floor((d.uptime_s % 3600) / 60)}m`;

  const exportLogs = async () => {
    setBusy(true);
    try {
      const name = await downloadFile('/admin/support/logs', token);
      show(t('support.exported', { name }));
    } catch (e) {
      show(errorText(t, e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(d.device_code);
    } catch {
      const el = document.getElementById('support-device-code');
      if (el) window.getSelection()?.selectAllChildren(el);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const lic = `${t(`lic.status.${d.license.status}` as TKey)}${d.license.edition ? ` · ${d.license.edition.toUpperCase()}` : ''}${d.license.days_left !== null ? ` · ${t('lic.daysLeft', { n: d.license.days_left })}` : ''}`;
  const rows: [string, React.ReactNode][] = [
    [t('support.app'), <span>{t(`support.platform.${d.platform}` as TKey)}</span>],
    [t('admin.version'), <span className="font-num font-semibold">{d.version}</span>],
    [t('admin.license'), lic],
    [
      t('support.deviceCode'),
      <span className="flex flex-wrap items-center gap-2">
        <span id="support-device-code" className="font-num select-all font-semibold tracking-wide">
          {d.device_code}
        </span>
        <Button size="sm" variant="ghost" onClick={copy}>
          {copied ? t('lic.copied') : t('lic.copy')}
        </Button>
      </span>,
    ],
    [t('admin.serverUrl'), <span className="font-num font-semibold text-brand-700">{d.server_url}</span>],
    [t('admin.ipAddresses'), <span className="font-num">{d.ip_addresses.join(', ') || '—'}</span>],
    [t('admin.uptime'), <span className="font-num">{up}</span>],
    [t('support.dbSize'), <span className="font-num">{`${size(d.db_bytes)} · ${t('support.dbVersion', { n: d.schema_version })}`}</span>],
    [t('support.lastBackup'), d.last_backup_at ? <span className="font-num" dir="ltr">{fmtTime(d.last_backup_at)}</span> : <span className="text-red-700">{t('support.never')}</span>],
    [
      t('support.counts'),
      t('support.countsText', { tables: d.counts.tables, items: d.counts.items, staff: d.counts.staff, orders: d.counts.orders_today, printers: d.counts.printers }),
    ],
    [t('admin.liveScreens'), <span className="font-num">{d.ws_clients}</span>],
  ];

  return (
    <div className="space-y-5">
      <Toast toast={toast} />
      <PageTitle
        actions={
          <Button variant="secondary" onClick={info.reload}>
            <Icon name="refresh" />
            {t('common.refresh')}
          </Button>
        }
      >
        {t('admin.support')}
      </PageTitle>

      <Card className="p-5">
        <p className="mb-4 text-stone-700">{t('support.intro')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={exportLogs} disabled={busy}>
            {busy ? <Spinner /> : <Icon name="download" />}
            {t('support.export')}
          </Button>
          <span className="min-w-0 flex-1 text-sm text-stone-500">{t('support.exportHint')}</span>
        </div>
        <p className="mt-4 rounded-xl bg-stone-50 p-3 text-sm text-stone-600">{t(d.platform === 'pc' ? 'support.remotePc' : 'support.remoteAndroid')}</p>
      </Card>

      <Card className="divide-y divide-stone-100">
        {rows.map(([k, v]) => (
          <div key={k} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
            <span className="w-40 text-sm text-stone-500">{k}</span>
            <span className="min-w-0 flex-1">{v}</span>
          </div>
        ))}
      </Card>

      <UpdateCard initial={d.update} show={show} />

      <section>
        <h3 className="mb-2 font-semibold">{t('support.errors')}</h3>
        {d.errors.length === 0 ? (
          <Card className="p-4 text-sm text-emerald-800">{t('support.noErrors')}</Card>
        ) : (
          <Card className="divide-y divide-stone-100">
            {d.errors.map((e, i) => (
              <div key={`${e.at}-${i}`} className="px-4 py-2.5 text-sm" dir="ltr">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge color={e.level === 'error' ? 'red' : 'amber'}>{e.level}</Badge>
                  <span className="font-num text-stone-500">{fmtTime(e.at)}</span>
                  <span className="font-num font-medium">{e.where}</span>
                </div>
                <p className="font-num mt-1 break-words text-stone-700">{e.message}</p>
              </div>
            ))}
          </Card>
        )}
      </section>

      <section>
        <h3 className="mb-2 font-semibold">{t('support.feedback')}</h3>
        {d.feedback.length === 0 ? (
          <Card className="p-4 text-sm text-stone-500">{t('support.noFeedback')}</Card>
        ) : (
          <Card className="divide-y divide-stone-100">
            {d.feedback.map((f) => (
              <div key={f.id} className="px-4 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge color={f.category === 'problem' ? 'red' : f.category === 'idea' ? 'green' : 'blue'}>{t(`fb.cat.${f.category}` as TKey)}</Badge>
                  <span className="font-medium">{f.user_name ?? '—'}</span>
                  {f.user_role && <span className="text-stone-500">{t(`role.${f.user_role}` as TKey)}</span>}
                  <span className="font-num text-stone-500" dir="ltr">
                    {fmtTime(f.at)}
                  </span>
                  {f.screen && (
                    <span className="font-num rounded bg-stone-100 px-1.5 text-xs text-stone-600" dir="ltr">
                      {f.screen}
                    </span>
                  )}
                </div>
                <p className="mt-1 whitespace-pre-line break-words text-start text-stone-800" dir="auto">
                  {f.text}
                </p>
              </div>
            ))}
          </Card>
        )}
      </section>
    </div>
  );
}

/** "New version available": checks the update feed (only when there is internet), never installs anything. */
function UpdateCard({ initial, show }: { initial: UpdateInfo; show: (text: string, kind?: 'ok' | 'error') => void }) {
  const { t, lang } = useI18n();
  const token = useToken();
  const [u, setU] = useState<UpdateInfo>(initial);
  const [busy, setBusy] = useState<'check' | 'backup' | null>(null);

  const check = async () => {
    setBusy('check');
    try {
      setU(await api.get<UpdateInfo>('/admin/update?force=1', { token }));
    } catch (e) {
      show(errorText(t, e), 'error');
    } finally {
      setBusy(null);
    }
  };
  const backup = async () => {
    setBusy('backup');
    try {
      const r = await api.post<{ backup: Backup }>('/admin/backups', undefined, { token });
      show(t('update.backupDone', { name: r.backup.name }));
    } catch (e) {
      show(errorText(t, e), 'error');
    } finally {
      setBusy(null);
    }
  };

  const notes = lang === 'ur' ? u.notes_ur || u.notes_en : u.notes_en || u.notes_ur;
  let status: React.ReactNode;
  if (!u.configured) status = <p className="text-stone-600">{t('update.notConfigured')}</p>;
  else if (u.error) status = <p className="text-stone-600">{u.error.includes('not valid') ? t('update.invalid') : u.error.includes('reach') ? t('update.offline') : u.error}</p>;
  else if (u.available && u.latest)
    status = (
      <div className="space-y-3">
        <p className="text-lg font-semibold text-emerald-800">{t('update.available', { v: u.latest })}</p>
        {u.released && <p className="text-sm text-stone-500">{t('update.released', { date: u.released })}</p>}
        {notes && (
          <p className="whitespace-pre-line rounded-xl bg-stone-50 p-3 text-start text-sm text-stone-700" dir="auto">
            {notes}
          </p>
        )}
        <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">{t('update.backupFirst')}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={backup} disabled={busy !== null}>
            {busy === 'backup' ? <Spinner /> : <Icon name="server" />}
            {t('update.backupNow')}
          </Button>
          {u.url && (
            <a href={u.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2.5 font-semibold text-white hover:bg-brand-700">
              <Icon name="download" />
              {t('update.download')}
            </a>
          )}
        </div>
      </div>
    );
  else if (u.checked_at) status = <p className="text-emerald-800">{t('update.upToDate')}</p>;
  else status = null;

  return (
    <Card className="p-5">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h3 className="font-semibold">{t('update.title')}</h3>
        <span className="font-num text-sm text-stone-500">{t('update.current', { v: u.current })}</span>
        {u.configured && (
          <Button size="sm" variant="secondary" className="ms-auto" onClick={check} disabled={busy !== null}>
            {busy === 'check' ? <Spinner /> : <Icon name="refresh" />}
            {t('update.check')}
          </Button>
        )}
      </div>
      {status}
      {u.checked_at && <p className="mt-2 text-xs text-stone-400">{t('update.checkedAt', { time: fmtTime(u.checked_at) })}</p>}
    </Card>
  );
}
