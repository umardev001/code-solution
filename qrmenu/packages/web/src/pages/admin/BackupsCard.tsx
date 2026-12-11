/** Admin → System → Backups: list, backup now, download, restore (from the list or from a file), extra folder. */
import { useRef, useState } from 'react';
import type { Backup, BackupsResponse, RestoreResponse } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { downloadFile } from '../../lib/files';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { Badge, Button, Card, Field, Icon, Input, Sheet, Spinner } from '../../components/ui';
import { fmtTime, Loading, useLoad, useToken } from './common';

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function BackupsCard({ show }: { show: (text: string, kind?: 'ok' | 'error') => void }) {
  const { t } = useI18n();
  const token = useToken();
  const list = useLoad(() => api.get<BackupsResponse>('/admin/backups', { token }), [token]);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ when: string; run: () => Promise<RestoreResponse> } | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  if (!list.data) return <Loading error={list.error} retry={list.reload} />;
  const d = list.data;
  const extra = folder ?? d.extra_folder;

  const act = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      show(errorText(t, e), 'error');
    } finally {
      setBusy(null);
    }
  };

  const restore = async () => {
    if (!confirm) return;
    const c = confirm;
    await act('restore', async () => {
      await c.run();
      setConfirm(null);
      show(t('backup.restored', { when: c.when }));
      // the restored data may have other staff or settings: start the admin fresh
      setTimeout(() => window.location.reload(), 1500);
    });
  };

  const askRestore = (b: Backup) =>
    setConfirm({ when: fmtTime(b.created_at), run: () => api.post<RestoreResponse>(`/admin/backups/${encodeURIComponent(b.name)}/restore`, undefined, { token }) });

  const pickFile = (f: File | undefined) => {
    if (!f) return;
    setConfirm({
      when: f.name,
      run: () => api.post<RestoreResponse>('/admin/restore', undefined, { token, raw: new Blob([f], { type: 'application/octet-stream' }) }),
    });
    if (fileInput.current) fileInput.current.value = '';
  };

  return (
    <Card className="mb-6 p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold">{t('backup.title')}</h3>
          <p className="text-sm text-stone-600">{t('backup.text', { n: d.keep })}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={!!busy}
            onClick={() =>
              act('now', async () => {
                const r = await api.post<{ backup: Backup }>('/admin/backups', undefined, { token });
                show(t('backup.made', { name: r.backup.name }));
                await list.reload();
              })
            }
          >
            {busy === 'now' ? <Spinner /> : null} {t('backup.now')}
          </Button>
          <Button
            variant="secondary"
            disabled={!!busy}
            onClick={() =>
              act('download', async () => {
                await downloadFile('/admin/backup', token);
                await list.reload();
              })
            }
          >
            {busy === 'download' ? <Spinner /> : null} {t('backup.download')}
          </Button>
          <Button variant="secondary" disabled={!!busy} onClick={() => fileInput.current?.click()}>
            {t('backup.restoreFile')}
          </Button>
          <input ref={fileInput} type="file" accept=".qrbackup,application/zip,application/octet-stream" className="hidden" onChange={(e) => pickFile(e.target.files?.[0])} />
        </div>
      </div>

      <div className="mb-3 grid gap-1 text-sm text-stone-600" dir="ltr">
        <div>
          <span className="text-stone-500">{t('backup.folder')}: </span>
          <span className="font-num break-all">{d.folder}</span>
        </div>
        <div>
          <span className="text-stone-500">{t('backup.last')}: </span>
          {d.last_backup_at ? fmtTime(d.last_backup_at) : '—'}
        </div>
      </div>

      <div className="max-h-72 overflow-y-auto rounded-xl border border-stone-100">
        <table className="w-full text-sm">
          <tbody className="divide-y divide-stone-100">
            {d.backups.map((b) => (
              <tr key={b.name}>
                <td className="px-3 py-2">{fmtTime(b.created_at)}</td>
                <td className="px-2 py-2">
                  <Badge color={b.reason === 'auto' ? 'stone' : b.reason === 'day-close' ? 'green' : b.reason.startsWith('before') ? 'amber' : 'blue'}>{t(`backup.reason.${b.reason}` as TKey)}</Badge>
                </td>
                <td className="font-num px-2 py-2 text-stone-500">{kb(b.size)}</td>
                <td className="px-3 py-2 text-end whitespace-nowrap">
                  <Button size="sm" variant="ghost" aria-label={t('backup.download')} title={t('backup.download')} disabled={!!busy} onClick={() => act(`dl-${b.name}`, async () => void (await downloadFile(`/admin/backups/${encodeURIComponent(b.name)}`, token, b.name)))}>
                    <Icon name="download" />
                  </Button>
                  <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => askRestore(b)}>
                    {t('backup.restore')}
                  </Button>
                </td>
              </tr>
            ))}
            {d.backups.length === 0 && (
              <tr>
                <td className="p-6 text-center text-stone-500">{t('backup.none')}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
        <Field label={t('backup.extra')} hint={d.extra_error ? <span className="text-red-700">{d.extra_error}</span> : t('backup.extraHint')}>
          <Input dir="ltr" value={extra} onChange={(e) => setFolder(e.target.value)} placeholder="E:\QRMenuBackups" />
        </Field>
        <Button
          variant="secondary"
          className="mb-6"
          disabled={!!busy || extra === d.extra_folder}
          onClick={() =>
            act('folder', async () => {
              await api.put<BackupsResponse>('/admin/backups/folder', { extra_folder: extra.trim() }, { token });
              setFolder(null);
              await list.reload();
            })
          }
        >
          {t('backup.extraSave')}
        </Button>
      </div>
      <p className="text-sm text-stone-500">{t('backup.anotherDevice')}</p>

      <Sheet
        open={!!confirm}
        onClose={() => busy !== 'restore' && setConfirm(null)}
        title={t('backup.restore')}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" disabled={busy === 'restore'} onClick={() => setConfirm(null)}>
              {t('common.cancel')}
            </Button>
            <Button className="bg-red-600 hover:bg-red-700" disabled={busy === 'restore'} onClick={restore}>
              {busy === 'restore' ? <Spinner /> : null} {t('backup.restore')}
            </Button>
          </div>
        }
      >
        <p className="text-stone-700">{confirm ? t('backup.restoreConfirm', { when: confirm.when }) : ''}</p>
        {busy === 'restore' && <p className="mt-3 text-sm text-amber-700">{t('backup.restoring')}</p>}
      </Sheet>
    </Card>
  );
}
