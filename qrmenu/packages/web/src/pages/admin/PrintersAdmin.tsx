/** Printers: LAN / USB / Bluetooth thermal printers, 58 or 80 mm, what each prints, category routing, test print. */
import { useMemo, useState } from 'react';
import { printerAddressProblem, type Category, type PrintJob, type Printer } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { useToast } from '../../lib/hooks';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { Button, Card, Empty, Field, Icon, Input, Select, Sheet, Toast, Toggle, cx } from '../../components/ui';
import { PrinterChip } from '../cashier/QueueTab';
import { nativeApp } from '../../lib/sound';
import { Loading, PageTitle, useLoad, useToken } from './common';

type Form = Pick<Printer, 'name' | 'connection' | 'address' | 'paper_width' | 'use_for' | 'active' | 'open_drawer'> & { id?: string; category_ids: string[] };
const EMPTY: Form = { name: '', connection: 'lan', address: '', paper_width: 80, use_for: 'kitchen', active: true, open_drawer: false, category_ids: [] };

export function PrintersAdmin() {
  const { t } = useI18n();
  const token = useToken();
  const { toast, show } = useToast();
  const printers = useLoad(() => api.get<{ printers: Printer[] }>('/admin/printers', { token }).then((r) => r.printers), [token]);
  const cats = useLoad(() => api.get<{ categories: Category[] }>('/admin/categories', { token }).then((r) => r.categories), [token]);
  const [edit, setEdit] = useState<Form | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function test(p: Printer) {
    setBusy(p.id);
    try {
      const r = await api.post<{ job: PrintJob }>(`/admin/printers/${p.id}/test`, {}, { token });
      if (r.job.status === 'done') show(t('printer.testOk'));
      else show(t('printer.testFail', { e: r.job.last_error ?? r.job.status }), 'error');
    } catch (e) {
      show(errorText(t, e), 'error');
    } finally {
      setBusy(null);
      printers.reload();
    }
  }

  async function save(f: Form) {
    const body = { name: f.name.trim(), connection: f.connection, address: f.address.trim(), paper_width: f.paper_width, use_for: f.use_for, active: f.active, open_drawer: f.open_drawer };
    try {
      const saved = f.id
        ? (await api.patch<{ printer: Printer }>(`/admin/printers/${f.id}`, body, { token })).printer
        : (await api.post<{ printer: Printer }>('/admin/printers', body, { token })).printer;
      // category routing lives on the category: point the ticked ones here, untick the rest
      for (const c of cats.data ?? []) {
        const want = f.category_ids.includes(c.id);
        if (want && c.printer_id !== saved.id) await api.patch(`/admin/categories/${c.id}`, { printer_id: saved.id }, { token });
        if (!want && c.printer_id === saved.id) await api.patch(`/admin/categories/${c.id}`, { printer_id: null }, { token });
      }
      setEdit(null);
      show(t('admin.saved'));
      printers.reload();
      cats.reload();
    } catch (e) {
      show(errorText(t, e), 'error');
    }
  }

  async function remove(id: string) {
    if (!confirm(t('admin.confirmDelete'))) return;
    try {
      await api.del(`/admin/printers/${id}`, { token });
      setEdit(null);
      show(t('admin.deleted'));
      printers.reload();
      cats.reload();
    } catch (e) {
      show(errorText(t, e), 'error');
    }
  }

  if (!printers.data || !cats.data) return <Loading error={printers.error ?? cats.error} retry={printers.reload} />;
  const catName = (id: string) => cats.data!.find((c) => c.id === id)?.name ?? '';

  return (
    <div>
      <PageTitle
        actions={
          <Button onClick={() => setEdit({ ...EMPTY })}>
            <Icon name="plus" /> {t('printer.add')}
          </Button>
        }
      >
        {t('admin.printers')}
      </PageTitle>
      {printers.data.length === 0 ? (
        <Empty>{t('printer.none')}</Empty>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {printers.data.map((p) => (
            <Card key={p.id} className={cx('p-4', !p.active && 'opacity-60')}>
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-stone-100">
                  <Icon name="print" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{p.name}</div>
                  <div className="truncate text-sm text-stone-500">
                    {t(`printer.${p.connection}` as TKey)} · {p.address} · {p.paper_width} mm
                  </div>
                  <div className="mt-1 text-sm">{t(`printer.use.${p.use_for}` as TKey)}</div>
                  {p.category_ids.length > 0 && <div className="mt-0.5 text-xs text-stone-500">{p.category_ids.map(catName).join(', ')}</div>}
                  <div className="mt-2">
                    <PrinterChip p={p} />
                  </div>
                  {p.last_error && p.status === 'offline' && <p className="mt-1 text-xs text-red-700">{p.last_error}</p>}
                </div>
              </div>
              <div className="mt-3 flex justify-end gap-2">
                <Button size="sm" variant="secondary" disabled={busy === p.id} onClick={() => test(p)}>
                  {t('printer.test')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEdit({ ...p, category_ids: [...p.category_ids] })}>
                  {t('common.edit')}
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
      {edit && <PrinterSheet form={edit} categories={cats.data} onClose={() => setEdit(null)} onSave={save} onDelete={edit.id ? () => remove(edit.id!) : undefined} />}
      <Toast toast={toast} />
    </div>
  );
}

function PrinterSheet({ form, categories, onClose, onSave, onDelete }: { form: Form; categories: Category[]; onClose: () => void; onSave: (f: Form) => void; onDelete?: () => void }) {
  const { t } = useI18n();
  const [f, setF] = useState<Form>(form);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((o) => ({ ...o, [k]: v }));
  const problem = f.address.trim() ? printerAddressProblem(f.connection, f.address) : null;
  const ok = f.name.trim().length > 0 && f.address.trim().length > 0 && !problem;
  return (
    <Sheet
      open
      onClose={onClose}
      title={f.id ? t('printer.edit') : t('printer.add')}
      footer={
        <div className="flex gap-2">
          {onDelete && (
            <Button variant="dangerGhost" onClick={onDelete}>
              {t('common.delete')}
            </Button>
          )}
          <Button variant="secondary" className="ms-auto" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button disabled={!ok} onClick={() => onSave(f)}>
            {t('common.save')}
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <Field label={t('admin.name')}>
          <Input value={f.name} maxLength={80} placeholder="Kitchen" onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label={t('printer.connection')}>
          <div className="grid grid-cols-3 gap-1.5">
            {(['lan', 'usb', 'bluetooth'] as const).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => set('connection', c)}
                className={cx('rounded-xl px-2 py-2 text-sm font-medium ring-1', f.connection === c ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white ring-stone-300')}
              >
                {t(`printer.${c}` as TKey)}
              </button>
            ))}
          </div>
        </Field>
        <Field label={t('printer.address')} hint={problem ?? t(`printer.addr.${f.connection}` as TKey)}>
          <Input value={f.address} className={cx('font-num', problem && 'border-red-500')} onChange={(e) => set('address', e.target.value)} />
        </Field>
        {f.connection === 'bluetooth' && <PairedPrinters current={f.address} onPick={(a) => set('address', a)} />}
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('printer.paper')}>
            <Select value={f.paper_width} onChange={(e) => set('paper_width', Number(e.target.value) as 58 | 80)}>
              <option value={80}>80 mm</option>
              <option value={58}>58 mm</option>
            </Select>
          </Field>
          <Field label={t('printer.useFor')}>
            <Select value={f.use_for} onChange={(e) => set('use_for', e.target.value as Form['use_for'])}>
              {(['kitchen', 'bar', 'bill', 'all'] as const).map((u) => (
                <option key={u} value={u}>
                  {t(`printer.use.${u}` as TKey)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {(f.use_for === 'kitchen' || f.use_for === 'bar' || f.use_for === 'all') && (
          <Field label={t('printer.categories')} hint={t('printer.categoriesHint')}>
            <div className="flex flex-wrap gap-1.5">
              {categories.map((c) => {
                const on = f.category_ids.includes(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => set('category_ids', on ? f.category_ids.filter((x) => x !== c.id) : [...f.category_ids, c.id])}
                    className={cx('rounded-full px-3 py-1 text-sm ring-1', on ? 'bg-stone-900 text-white ring-stone-900' : 'bg-white ring-stone-300')}
                  >
                    {c.name}
                  </button>
                );
              })}
            </div>
          </Field>
        )}
        {(f.use_for === 'bill' || f.use_for === 'all') && <Toggle checked={f.open_drawer} onChange={(v) => set('open_drawer', v)} label={t('printer.drawer')} />}
        <div>
          <Toggle checked={f.active} onChange={(v) => set('active', v)} label={t('printer.active')} />
        </div>
      </div>
    </Sheet>
  );
}

/** On the Android server phone: pick a paired Bluetooth printer instead of typing its address. */
function PairedPrinters({ current, onPick }: { current: string; onPick: (address: string) => void }) {
  const { t } = useI18n();
  const devices = useMemo(() => {
    const read = nativeApp()?.bluetoothPrinters;
    if (!read) return null;
    try {
      const list = JSON.parse(read()) as { name: string; address: string }[];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }, []);
  if (devices === null) return null;
  return (
    <div className="rounded-xl bg-stone-50 p-3 ring-1 ring-stone-200">
      <p className="mb-2 text-sm font-medium">{devices.length ? t('printer.paired') : t('printer.pairedNone')}</p>
      <div className="flex flex-wrap gap-1.5">
        {devices.map((d) => (
          <button
            key={d.address}
            type="button"
            onClick={() => onPick(d.address)}
            className={cx('rounded-xl px-3 py-1.5 text-start text-sm ring-1', current.trim().toUpperCase() === d.address ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white ring-stone-300')}
          >
            <span className="block font-medium">{d.name}</span>
            <span className="font-num text-xs opacity-80">{d.address}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
