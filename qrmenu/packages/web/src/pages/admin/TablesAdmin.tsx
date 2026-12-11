/** Tables: add / edit / delete, new QR token, and printable table cards (WiFi QR + menu QR). */
import { useState } from 'react';
import type { AdminTable, QrCard } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { useToast } from '../../lib/hooks';
import { Badge, Button, Card, Field, Icon, Input, Sheet, Toast } from '../../components/ui';
import { Loading, PageTitle, useLoad, useToken } from './common';

interface QrCards {
  restaurant_name: string;
  restaurant_name_ur: string;
  wifi_ssid: string;
  server_url: string;
  cards: QrCard[];
}

export function TablesAdmin() {
  const { t } = useI18n();
  const token = useToken();
  const { toast, show } = useToast();
  const tables = useLoad(() => api.get<{ tables: AdminTable[] }>('/admin/tables', { token }).then((r) => r.tables), [token]);
  const [edit, setEdit] = useState<Partial<AdminTable> | null>(null);
  // the setup wizard opens /admin/tables?print=1 to print the new cards right away
  const [print, setPrint] = useState(() => new URLSearchParams(window.location.search).get('print') === '1');

  if (print) return <QrCardsPrint onBack={() => setPrint(false)} />;
  if (!tables.data) return <Loading error={tables.error} retry={tables.reload} />;

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      show(ok);
      await tables.reload();
      return true;
    } catch (e) {
      show(errorText(t, e), 'error');
      return false;
    }
  };

  return (
    <div>
      <Toast toast={toast} />
      <PageTitle
        actions={
          <>
            <Button variant="secondary" onClick={() => setEdit({ label: '', area: 'Hall', seats: 4, sort: tables.data!.length + 1 })}>
              <Icon name="plus" /> {t('admin.addTable')}
            </Button>
            <Button onClick={() => setPrint(true)}>
              <Icon name="print" /> {t('admin.printQr')}
            </Button>
          </>
        }
      >
        {t('admin.tables')}
      </PageTitle>
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-stone-50 text-start text-xs uppercase tracking-wide text-stone-500">
            <tr>
              <th className="px-4 py-2 text-start">{t('common.table')}</th>
              <th className="px-2 py-2 text-start">{t('admin.area')}</th>
              <th className="px-2 py-2 text-start">{t('admin.seats')}</th>
              <th className="px-2 py-2 text-start">{t('admin.status')}</th>
              <th className="px-2 py-2 text-start">{t('admin.menuLink')}</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {tables.data.map((tb) => (
              <tr key={tb.id}>
                <td className="font-num px-4 py-2.5 text-lg font-semibold">{tb.label}</td>
                <td className="px-2 py-2.5">{tb.area}</td>
                <td className="font-num px-2 py-2.5">{tb.seats}</td>
                <td className="px-2 py-2.5">
                  <Badge color={tb.status === 'free' ? 'stone' : tb.status === 'occupied' ? 'orange' : 'violet'}>{t(tb.status === 'free' ? 'waiter.free' : tb.status === 'occupied' ? 'waiter.occupied' : 'waiter.bill')}</Badge>
                </td>
                <td className="max-w-72 px-2 py-2.5">
                  <a href={tb.menu_url} target="_blank" rel="noreferrer" className="font-num block truncate text-xs text-sky-700 underline" dir="ltr">
                    {tb.menu_url}
                  </a>
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 text-end">
                  <Button size="sm" variant="ghost" onClick={() => setEdit(tb)}>
                    {t('common.edit')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    title={t('admin.newQrHint')}
                    onClick={() => confirm(t('admin.newQrConfirm')) && run(() => api.post(`/admin/tables/${tb.id}/regenerate-token`, undefined, { token }), t('admin.saved'))}
                  >
                    <Icon name="refresh" className="h-4 w-4" /> {t('admin.newQr')}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      {edit && (
        <TableSheet
          table={edit}
          onClose={() => setEdit(null)}
          onSave={async (body) => {
            const ok = await run(() => (edit.id ? api.patch(`/admin/tables/${edit.id}`, body, { token }) : api.post('/admin/tables', body, { token })), t('admin.saved'));
            if (ok) setEdit(null);
          }}
          onDelete={
            edit.id
              ? async () => {
                  if (!confirm(t('admin.confirmDelete'))) return;
                  if (await run(() => api.del(`/admin/tables/${edit.id}`, { token }), t('admin.deleted'))) setEdit(null);
                }
              : undefined
          }
        />
      )}
    </div>
  );
}

function TableSheet({ table, onClose, onSave, onDelete }: { table: Partial<AdminTable>; onClose: () => void; onSave: (b: object) => void; onDelete?: () => void }) {
  const { t } = useI18n();
  const [f, setF] = useState({ label: table.label ?? '', area: table.area ?? '', seats: table.seats ?? 4, sort: table.sort ?? 0 });
  return (
    <Sheet
      open
      onClose={onClose}
      title={table.id ? `${t('common.table')} ${table.label}` : t('admin.addTable')}
      footer={
        <div className="flex gap-2">
          {onDelete && (
            <Button variant="dangerGhost" onClick={onDelete}>
              {t('common.delete')}
            </Button>
          )}
          <Button className="ms-auto" disabled={!f.label.trim()} onClick={() => onSave({ ...f, label: f.label.trim(), area: f.area.trim() })}>
            {t('common.save')}
          </Button>
        </div>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('admin.tableLabel')} hint={t('admin.tableLabelHint')}>
          <Input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} autoFocus />
        </Field>
        <Field label={t('admin.area')}>
          <Input value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })} placeholder="Hall / Family / Roof" />
        </Field>
        <Field label={t('admin.seats')}>
          <Input type="number" min={1} max={50} value={f.seats} onChange={(e) => setF({ ...f, seats: Math.max(1, Number(e.target.value) || 1) })} />
        </Field>
        <Field label={t('admin.sort')}>
          <Input type="number" value={f.sort} onChange={(e) => setF({ ...f, sort: Number(e.target.value) || 0 })} />
        </Field>
      </div>
    </Sheet>
  );
}

/** A4 sheet of table cards: scan WiFi first, then scan the menu (spec Section 9). */
function QrCardsPrint({ onBack }: { onBack: () => void }) {
  const { t } = useI18n();
  const token = useToken();
  const cards = useLoad(() => api.get<QrCards>('/admin/qr-cards', { token }), [token]);
  if (!cards.data) return <Loading error={cards.error} retry={cards.reload} />;
  const d = cards.data;
  const localOnly = /localhost|127\.0\.0\.1/.test(d.server_url);
  return (
    <div>
      <div className="no-print">
        <PageTitle
          actions={
            <>
              <Button variant="secondary" onClick={onBack}>
                ← {t('common.back')}
              </Button>
              <Button onClick={() => window.print()}>
                <Icon name="print" /> {t('admin.print')}
              </Button>
            </>
          }
        >
          {t('admin.printQr')}
        </PageTitle>
        <p className="mb-2 text-sm text-stone-600">
          {t('admin.qrServer')}: <span className="font-num font-semibold" dir="ltr">{d.server_url}</span>
        </p>
        {localOnly && <div className="mb-4 rounded-2xl bg-red-50 p-3 text-sm text-red-800 ring-1 ring-red-200">{t('admin.qrLocalhost')}</div>}
        {!d.wifi_ssid && <div className="mb-4 rounded-2xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">{t('admin.qrNoWifi')}</div>}
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 print:grid-cols-2 print:gap-3">
        {d.cards.map((c) => (
          <div key={c.table_id} className="break-inside-avoid rounded-2xl border-2 border-stone-800 bg-white p-4 text-stone-900" style={{ pageBreakInside: 'avoid' }}>
            <div className="text-center">
              <div className="text-lg font-semibold">{d.restaurant_name}</div>
              {d.restaurant_name_ur && <div className="font-urdu text-base" dir="rtl">{d.restaurant_name_ur}</div>}
              <div className="font-num mt-1 inline-block rounded-xl bg-stone-900 px-4 py-1 text-2xl font-bold text-white">
                {t('common.table')} {c.label}
              </div>
            </div>
            <div className="mt-3 grid grid-cols-[1fr_1.4fr] items-end gap-3">
              <div className="text-center">
                {c.wifi_qr_svg ? (
                  <>
                    <div className="mx-auto w-full max-w-[130px]" dangerouslySetInnerHTML={{ __html: c.wifi_qr_svg }} />
                    <div className="mt-1 text-xs font-semibold">① WiFi</div>
                    <div className="font-num text-[11px] leading-tight" dir="ltr">
                      {d.wifi_ssid}
                    </div>
                  </>
                ) : (
                  <div className="text-xs text-stone-400">WiFi QR</div>
                )}
              </div>
              <div className="text-center">
                <div className="mx-auto w-full max-w-[180px]" dangerouslySetInnerHTML={{ __html: c.menu_qr_svg }} />
                <div className="mt-1 text-sm font-semibold">② {t('admin.scanToOrder')}</div>
                <div className="font-urdu text-xs" dir="rtl">
                  مینو دیکھنے اور آرڈر کے لیے اسکین کریں
                </div>
              </div>
            </div>
            <div className="mt-2 text-center text-[10px] text-stone-500">{t('admin.qrCardFoot' as TKey)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
