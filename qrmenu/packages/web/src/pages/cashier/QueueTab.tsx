/** Print queue: printer status, every slip with its state; preview, print again, remove a waiting slip. */
import { useCallback, useEffect, useState } from 'react';
import type { PrintJob, Printer } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fetchBlob } from '../../lib/files';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { Badge, Button, Card, Icon, Sheet, Spinner } from '../../components/ui';
import { fmtTime } from '../admin/common';

type ToastFn = (text: string, kind?: 'ok' | 'error') => void;

export function PrinterChip({ p }: { p: Printer }) {
  const { t } = useI18n();
  const color = !p.active ? 'stone' : p.status === 'online' ? 'green' : p.status === 'offline' ? 'red' : 'stone';
  return (
    <Badge color={color}>
      <span className={`me-1.5 inline-block h-2 w-2 rounded-full ${color === 'green' ? 'bg-emerald-500' : color === 'red' ? 'bg-red-500' : 'bg-stone-400'}`} />
      {t(`printer.${p.status}` as TKey)}
      {p.queued > 0 && ` · ${t('printer.waiting', { n: p.queued })}`}
    </Badge>
  );
}

export function QueueTab({ tick, toast, onPrinters, onRetry }: { tick: number; toast: ToastFn; onPrinters: (p: Printer[]) => void; onRetry: (p: Printer) => void }) {
  const { t } = useI18n();
  const token = useAuth().session!.token;
  const [jobs, setJobs] = useState<PrintJob[] | null>(null);
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [preview, setPreview] = useState<{ job: PrintJob; url: string | null } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ jobs: PrintJob[]; printers: Printer[] }>('/print-jobs?limit=150', { token });
      setJobs(r.jobs);
      setPrinters(r.printers);
      onPrinters(r.printers);
    } catch (e) {
      toast(errorText(t, e), 'error');
    }
  }, [token, onPrinters, t, toast]);
  useEffect(() => {
    load();
    const h = setInterval(load, 5000);
    return () => clearInterval(h);
  }, [load, tick]);

  async function act(job: PrintJob, what: 'reprint' | 'cancel') {
    try {
      await api.post(`/print-jobs/${job.id}/${what}`, {}, { token });
      load();
    } catch (e) {
      toast(errorText(t, e), 'error');
    }
  }
  async function showPreview(job: PrintJob) {
    setPreview({ job, url: null });
    try {
      const blob = await fetchBlob(`/print-jobs/${job.id}/preview`, token);
      setPreview({ job, url: URL.createObjectURL(blob) });
    } catch (e) {
      setPreview(null);
      toast(errorText(t, e), 'error');
    }
  }
  const closePreview = () => {
    if (preview?.url) URL.revokeObjectURL(preview.url);
    setPreview(null);
  };

  const statusColor = (s: PrintJob['status']) => (s === 'done' ? 'green' : s === 'failed' ? 'red' : s === 'queued' ? 'amber' : s === 'printing' ? 'blue' : 'stone');

  return (
    <div className="space-y-4">
      {printers.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {printers.map((p) => (
            <Card key={p.id} className="p-4">
              <div className="flex items-center gap-2">
                <Icon name="print" className="text-stone-500" />
                <span className="font-semibold">{p.name}</span>
                <span className="text-xs text-stone-500">
                  {p.paper_width} mm · {t(`printer.use.${p.use_for}` as TKey)}
                </span>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <PrinterChip p={p} />
                {p.queued > 0 && (
                  <Button size="sm" variant="secondary" className="ms-auto" onClick={() => onRetry(p)}>
                    <Icon name="refresh" className="h-4 w-4" />
                    {t('queue.retry')}
                  </Button>
                )}
              </div>
              {p.last_error && p.status === 'offline' && <p className="mt-2 text-xs text-red-700">{p.last_error}</p>}
            </Card>
          ))}
        </div>
      )}
      <Card className="overflow-hidden">
        {!jobs ? (
          <div className="flex justify-center p-10">
            <Spinner className="h-7 w-7 text-brand-600" />
          </div>
        ) : jobs.length === 0 ? (
          <p className="p-10 text-center text-stone-500">{printers.length ? t('queue.none') : t('printer.none')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <tbody className="divide-y divide-stone-100">
                {jobs.map((j) => (
                  <tr key={j.id}>
                    <td className="whitespace-nowrap px-4 py-2 text-stone-500">{fmtTime(j.created_at)}</td>
                    <td className="px-2 py-2">
                      <div className="font-medium">{j.title}</div>
                      <div className="text-xs text-stone-500">
                        {t(`queue.kind.${j.kind}` as TKey)} · {j.printer_name ?? '—'}
                      </div>
                    </td>
                    <td className="px-2 py-2">
                      <Badge color={statusColor(j.status)}>{t(`queue.status.${j.status}` as TKey)}</Badge>
                      {j.attempts > 1 && <span className="ms-1 text-xs text-stone-500">{t('queue.tries', { n: j.attempts })}</span>}
                      {j.last_error && j.status !== 'done' && <div className="mt-0.5 max-w-64 truncate text-xs text-red-700" title={j.last_error}>{j.last_error}</div>}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2 text-end">
                      {j.kind !== 'drawer' && (
                        <Button size="sm" variant="ghost" onClick={() => showPreview(j)}>
                          {t('queue.preview')}
                        </Button>
                      )}
                      {j.status === 'queued' ? (
                        <Button size="sm" variant="dangerGhost" onClick={() => act(j, 'cancel')}>
                          {t('queue.remove')}
                        </Button>
                      ) : (
                        j.kind !== 'drawer' && (
                          <Button size="sm" variant="ghost" onClick={() => act(j, 'reprint')}>
                            {t('queue.reprint')}
                          </Button>
                        )
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {preview && (
        <Sheet open onClose={closePreview} title={preview.job.title}>
          <div className="flex justify-center rounded-xl bg-stone-200 p-4">
            {preview.url ? <img src={preview.url} alt={preview.job.title} className="w-full max-w-[384px] bg-white shadow [image-rendering:pixelated]" /> : <Spinner className="h-7 w-7 text-brand-600" />}
          </div>
        </Sheet>
      )}
    </div>
  );
}
