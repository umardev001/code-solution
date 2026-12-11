/** Menu editor: categories, items (EN/UR), photo upload, sizes (variants), add-ons, out-of-stock. */
import { useMemo, useState } from 'react';
import { ITEM_TAGS, pickLang, type Addon, type Category, type Item, type Variant } from '@qrmenu/shared';
import { api, ApiError } from '../../lib/api';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { useToast } from '../../lib/hooks';
import { Badge, Button, Card, cx, Field, FoodTile, Icon, Input, Money, Select, Sheet, Spinner, Textarea, Toast, Toggle } from '../../components/ui';
import { Loading, MoneyInput, PageTitle, useLoad, useToken } from './common';

export function MenuAdmin() {
  const { t, lang } = useI18n();
  const token = useToken();
  const { toast, show } = useToast();
  const cats = useLoad(() => api.get<{ categories: Category[] }>('/admin/categories', { token }).then((r) => r.categories), [token]);
  const items = useLoad(() => api.get<{ items: Item[] }>('/admin/items', { token }).then((r) => r.items), [token]);
  const [catId, setCatId] = useState<string>('');
  const [editCat, setEditCat] = useState<Partial<Category> | null>(null);
  const [editItem, setEditItem] = useState<Item | 'new' | null>(null);
  const [q, setQ] = useState('');

  const list = useMemo(
    () => (items.data ?? []).filter((i) => (!catId || i.category_id === catId) && (!q || `${i.name_en} ${i.name_ur}`.toLowerCase().includes(q.toLowerCase()))),
    [items.data, catId, q],
  );

  if (!cats.data || !items.data) return <Loading error={cats.error ?? items.error} retry={() => (cats.reload(), items.reload())} />;

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) show(ok);
      await Promise.all([cats.reload(), items.reload()]);
      return true;
    } catch (e) {
      show(errorText(t, e), 'error');
      return false;
    }
  };

  const setAvailable = (i: Item, available: boolean) => {
    items.setData((l) => l?.map((x) => (x.id === i.id ? { ...x, available } : x)) ?? null);
    run(() => api.patch(`/admin/items/${i.id}`, { available }, { token }));
  };

  return (
    <div>
      <Toast toast={toast} />
      <PageTitle
        actions={
          <>
            <Button variant="secondary" onClick={() => setEditCat({ name_en: '', name_ur: '', active: true, sort: (cats.data?.length ?? 0) + 1 })}>
              <Icon name="plus" /> {t('admin.addCategory')}
            </Button>
            <Button onClick={() => setEditItem('new')} disabled={!cats.data.length}>
              <Icon name="plus" /> {t('admin.addItem')}
            </Button>
          </>
        }
      >
        {t('admin.menu')}
      </PageTitle>

      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <Card className="h-fit p-2">
          <button onClick={() => setCatId('')} className={cx('flex w-full items-center justify-between rounded-xl px-3 py-2 text-start text-sm', !catId ? 'bg-brand-50 font-semibold text-brand-800' : 'hover:bg-stone-50')}>
            {t('common.all')} <span className="font-num text-stone-500">{items.data.length}</span>
          </button>
          {cats.data.map((c) => (
            <div key={c.id} className={cx('group flex items-center gap-1 rounded-xl', catId === c.id ? 'bg-brand-50' : 'hover:bg-stone-50')}>
              <button onClick={() => setCatId(c.id)} className={cx('flex min-w-0 flex-1 items-center justify-between px-3 py-2 text-start text-sm', catId === c.id && 'font-semibold text-brand-800', !c.active && 'text-stone-400 line-through')}>
                <span className="truncate">{pickLang(c.name_en, c.name_ur, lang)}</span>
                <span className="font-num text-stone-500">{items.data!.filter((i) => i.category_id === c.id).length}</span>
              </button>
              <button onClick={() => setEditCat(c)} className="rounded-lg p-1.5 text-stone-400 hover:bg-white hover:text-stone-700" aria-label={t('common.edit')}>
                <Icon name="settings" className="h-4 w-4" />
              </button>
            </div>
          ))}
        </Card>

        <div>
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('menu.search')} className="mb-3" />
          <Card className="divide-y divide-stone-100">
            {list.length === 0 && <p className="p-8 text-center text-stone-500">{t('menu.noResults')}</p>}
            {list.map((i) => (
              <div key={i.id} className="flex items-center gap-3 p-3">
                {i.image_url ? <img src={i.image_url} alt="" className="h-14 w-14 rounded-xl object-cover" /> : <FoodTile name={i.name_en} className="h-14 w-14 rounded-xl text-xl" />}
                <button className="min-w-0 flex-1 text-start" onClick={() => setEditItem(i)}>
                  <div className="font-medium">
                    {i.name_en} {i.name_ur && <span className="font-urdu ms-2 text-stone-500">{i.name_ur}</span>}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-sm text-stone-500">
                    {i.variants.length ? i.variants.map((v) => <span key={v.id} className="font-num">{v.name_en} <Money paisa={v.price} /></span>).reduce<React.ReactNode[]>((a, el, k) => (k ? [...a, ' · ', el] : [el]), []) : <Money paisa={i.base_price} />}
                    {i.addons.length > 0 && <Badge>{i.addons.length} add-ons</Badge>}
                    {i.tags.map((tag) => (
                      <Badge key={tag} color="orange">
                        {t(`tag.${tag}` as TKey)}
                      </Badge>
                    ))}
                  </div>
                </button>
                <Toggle checked={i.available} onChange={(v) => setAvailable(i, v)} label={<span className="hidden text-xs sm:inline">{i.available ? t('admin.inStock') : t('menu.outOfStock')}</span>} />
              </div>
            ))}
          </Card>
        </div>
      </div>

      {editCat && (
        <CategorySheet
          cat={editCat}
          onClose={() => setEditCat(null)}
          onSave={async (body) => {
            const ok = await run(() => (editCat.id ? api.patch(`/admin/categories/${editCat.id}`, body, { token }) : api.post('/admin/categories', body, { token })), t('admin.saved'));
            if (ok) setEditCat(null);
          }}
          onDelete={
            editCat.id
              ? async () => {
                  if (!confirm(t('admin.confirmDelete'))) return;
                  const ok = await run(() => api.del(`/admin/categories/${editCat.id}`, { token }), t('admin.deleted'));
                  if (ok) {
                    setEditCat(null);
                    setCatId('');
                  }
                }
              : undefined
          }
        />
      )}

      {editItem && (
        <ItemEditor
          key={editItem === 'new' ? 'new' : editItem.id}
          initial={editItem === 'new' ? null : editItem}
          categories={cats.data}
          defaultCategory={catId || cats.data[0]?.id}
          onClose={() => setEditItem(null)}
          onChanged={async (id) => {
            await items.reload();
            if (id) {
              const fresh = (await api.get<{ item: Item }>(`/admin/items/${id}`, { token })).item;
              setEditItem(fresh);
            }
          }}
          onDeleted={async () => {
            setEditItem(null);
            await items.reload();
            show(t('admin.deleted'));
          }}
        />
      )}
    </div>
  );
}

function CategorySheet({ cat, onClose, onSave, onDelete }: { cat: Partial<Category>; onClose: () => void; onSave: (b: object) => void; onDelete?: () => void }) {
  const { t } = useI18n();
  const [f, setF] = useState({ name_en: cat.name_en ?? '', name_ur: cat.name_ur ?? '', sort: cat.sort ?? 0, active: cat.active ?? true, station: cat.station ?? '' });
  return (
    <Sheet
      open
      onClose={onClose}
      title={cat.id ? t('admin.editCategory') : t('admin.addCategory')}
      footer={
        <div className="flex gap-2">
          {onDelete && (
            <Button variant="dangerGhost" onClick={onDelete}>
              {t('common.delete')}
            </Button>
          )}
          <Button className="ms-auto" disabled={!f.name_en.trim()} onClick={() => onSave({ ...f, name_en: f.name_en.trim(), name_ur: f.name_ur.trim(), station: f.station.trim() })}>
            {t('common.save')}
          </Button>
        </div>
      }
    >
      <div className="grid gap-3">
        <Field label={t('admin.nameEn')}>
          <Input value={f.name_en} onChange={(e) => setF({ ...f, name_en: e.target.value })} autoFocus />
        </Field>
        <Field label={t('admin.nameUr')}>
          <Input dir="rtl" className="font-urdu" value={f.name_ur} onChange={(e) => setF({ ...f, name_ur: e.target.value })} />
        </Field>
        <Field label={t('admin.sort')}>
          <Input type="number" value={f.sort} onChange={(e) => setF({ ...f, sort: Number(e.target.value) || 0 })} />
        </Field>
        <Field label={t('admin.station')} hint={t('admin.stationHint')}>
          <Input value={f.station} maxLength={30} onChange={(e) => setF({ ...f, station: e.target.value })} />
        </Field>
        <Toggle checked={f.active} onChange={(v) => setF({ ...f, active: v })} label={t('admin.visibleOnMenu')} />
      </div>
    </Sheet>
  );
}

/** Phone photos are often 3-5 MB: shrink in the browser to stay under the 1 MB upload limit. */
async function shrinkImage(file: File): Promise<Blob> {
  if (file.size <= 900_000 && /image\/(jpeg|png|webp)/.test(file.type)) return file;
  const bmp = await createImageBitmap(file);
  for (const [max, q] of [
    [1600, 0.85],
    [1200, 0.8],
    [900, 0.75],
  ] as const) {
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', q));
    if (blob && blob.size <= 900_000) return blob;
  }
  throw new Error('Photo is too large');
}

function ItemEditor({
  initial,
  categories,
  defaultCategory,
  onClose,
  onChanged,
  onDeleted,
}: {
  initial: Item | null;
  categories: Category[];
  defaultCategory?: string;
  onClose: () => void;
  onChanged: (id?: string) => Promise<void>;
  onDeleted: () => void;
}) {
  const { t } = useI18n();
  const token = useToken();
  const { toast, show } = useToast();
  const [f, setF] = useState({
    name_en: initial?.name_en ?? '',
    name_ur: initial?.name_ur ?? '',
    desc_en: initial?.desc_en ?? '',
    desc_ur: initial?.desc_ur ?? '',
    category_id: initial?.category_id ?? defaultCategory ?? '',
    base_price: initial?.base_price ?? 0,
    tags: initial?.tags ?? [],
    available: initial?.available ?? true,
    sort: initial?.sort ?? 0,
  });
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      const body = { ...f, name_en: f.name_en.trim(), name_ur: f.name_ur.trim(), desc_en: f.desc_en.trim(), desc_ur: f.desc_ur.trim() };
      if (initial) {
        await api.patch(`/admin/items/${initial.id}`, body, { token });
        show(t('admin.saved'));
        await onChanged(initial.id);
      } else {
        const r = await api.post<{ item: Item }>('/admin/items', body, { token });
        show(t('admin.saved'));
        await onChanged(r.item.id);
      }
    } catch (e) {
      show(errorText(t, e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const upload = async (file: File) => {
    if (!initial) return;
    setUploading(true);
    try {
      const blob = await shrinkImage(file);
      await api.post(`/admin/items/${initial.id}/image`, undefined, { token, raw: blob });
      await onChanged(initial.id);
      show(t('admin.saved'));
    } catch (e) {
      show(e instanceof ApiError ? errorText(t, e) : (e as Error).message, 'error');
    } finally {
      setUploading(false);
    }
  };

  const sub = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await onChanged(initial?.id);
    } catch (e) {
      show(errorText(t, e), 'error');
    }
  };

  return (
    <Sheet
      open
      wide
      onClose={onClose}
      title={initial ? initial.name_en : t('admin.addItem')}
      footer={
        <div className="flex gap-2">
          {initial && (
            <Button
              variant="ghost"
              className="text-red-700"
              onClick={async () => {
                if (!confirm(t('admin.confirmDelete'))) return;
                try {
                  await api.del(`/admin/items/${initial.id}`, { token });
                  onDeleted();
                } catch (e) {
                  show(errorText(t, e), 'error');
                }
              }}
            >
              {t('common.delete')}
            </Button>
          )}
          <Button className="ms-auto" disabled={busy || !f.name_en.trim() || !f.category_id} onClick={save}>
            {busy && <Spinner />} {t('common.save')}
          </Button>
        </div>
      }
    >
      <Toast toast={toast} />
      <div className="grid gap-4 md:grid-cols-[1fr_220px]">
        <div className="grid gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('admin.nameEn')}>
              <Input value={f.name_en} onChange={(e) => setF({ ...f, name_en: e.target.value })} />
            </Field>
            <Field label={t('admin.nameUr')}>
              <Input dir="rtl" className="font-urdu" value={f.name_ur} onChange={(e) => setF({ ...f, name_ur: e.target.value })} />
            </Field>
            <Field label={t('admin.descEn')}>
              <Textarea rows={2} value={f.desc_en} onChange={(e) => setF({ ...f, desc_en: e.target.value })} />
            </Field>
            <Field label={t('admin.descUr')}>
              <Textarea dir="rtl" rows={2} className="font-urdu" value={f.desc_ur} onChange={(e) => setF({ ...f, desc_ur: e.target.value })} />
            </Field>
            <Field label={t('admin.category')}>
              <Select value={f.category_id} onChange={(e) => setF({ ...f, category_id: e.target.value })}>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name_en}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t('admin.price')} hint={initial?.variants.length ? t('admin.priceHint') : undefined}>
              <MoneyInput value={f.base_price} onChange={(p) => setF({ ...f, base_price: p })} />
            </Field>
          </div>
          <div>
            <div className="mb-1 text-sm font-medium text-stone-700">{t('admin.tags')}</div>
            <div className="flex flex-wrap gap-2">
              {ITEM_TAGS.map((tag) => (
                <label key={tag} className={cx('cursor-pointer rounded-full px-3 py-1 text-sm ring-1', f.tags.includes(tag) ? 'bg-brand-600 text-white ring-brand-600' : 'ring-stone-300')}>
                  <input type="checkbox" className="hidden" checked={f.tags.includes(tag)} onChange={(e) => setF({ ...f, tags: e.target.checked ? [...f.tags, tag] : f.tags.filter((x) => x !== tag) })} />
                  {t(`tag.${tag}` as TKey)}
                </label>
              ))}
            </div>
          </div>
          <Toggle checked={f.available} onChange={(v) => setF({ ...f, available: v })} label={f.available ? t('admin.inStock') : t('menu.outOfStock')} />
        </div>

        <div>
          <div className="mb-1 text-sm font-medium text-stone-700">{t('admin.photo')}</div>
          {initial?.image_url ? <img src={initial.image_url} alt="" className="aspect-square w-full rounded-2xl object-cover" /> : <FoodTile name={f.name_en || '?'} className="aspect-square w-full rounded-2xl" />}
          {initial ? (
            <div className="mt-2 flex gap-2">
              <label className="flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-stone-900 px-3 py-2 text-sm font-medium text-white">
                {uploading ? <Spinner /> : <Icon name="image" />}
                {t('admin.upload')}
                <input type="file" accept="image/*" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
              </label>
              {initial.image_url && (
                <Button size="sm" variant="secondary" onClick={() => sub(() => api.del(`/admin/items/${initial.id}/image`, { token }))}>
                  <Icon name="x" />
                </Button>
              )}
            </div>
          ) : (
            <p className="mt-2 text-xs text-stone-500">{t('admin.saveFirst')}</p>
          )}
          <p className="mt-1 text-xs text-stone-500">{t('admin.photoHint')}</p>
        </div>
      </div>

      {initial && (
        <div className="mt-6 grid gap-6 md:grid-cols-2">
          <SubList<Variant>
            title={t('admin.variants')}
            hint={t('admin.variantsHint')}
            rows={initial.variants}
            render={(v) => (
              <>
                <span className="flex-1">
                  {v.name_en} {v.name_ur && <span className="font-urdu text-stone-500">· {v.name_ur}</span>}
                </span>
                <Money paisa={v.price} />
              </>
            )}
            onDelete={(v) => sub(() => api.del(`/admin/variants/${v.id}`, { token }))}
            onAdd={(row) => sub(() => api.post('/admin/variants', { item_id: initial.id, name_en: row.name_en, name_ur: row.name_ur, price: row.price, sort: initial.variants.length + 1 }, { token }))}
          />
          <SubList<Addon>
            title={t('admin.addons')}
            hint={t('admin.addonsHint')}
            withMax
            rows={initial.addons}
            render={(a) => (
              <>
                <span className={cx('flex-1', !a.available && 'text-stone-400 line-through')}>
                  {a.name_en} {a.name_ur && <span className="font-urdu text-stone-500">· {a.name_ur}</span>} <span className="font-num text-xs text-stone-500">(max {a.max_qty})</span>
                </span>
                <span>
                  + <Money paisa={a.price} />
                </span>
                <Toggle checked={a.available} onChange={(v) => sub(() => api.patch(`/admin/addons/${a.id}`, { available: v }, { token }))} />
              </>
            )}
            onDelete={(a) => sub(() => api.del(`/admin/addons/${a.id}`, { token }))}
            onAdd={(row) => sub(() => api.post('/admin/addons', { item_id: initial.id, name_en: row.name_en, name_ur: row.name_ur, price: row.price, max_qty: row.max_qty }, { token }))}
          />
        </div>
      )}
    </Sheet>
  );
}

function SubList<T extends { id: string }>({
  title,
  hint,
  rows,
  render,
  onDelete,
  onAdd,
  withMax,
}: {
  title: string;
  hint: string;
  rows: T[];
  render: (r: T) => React.ReactNode;
  onDelete: (r: T) => void;
  onAdd: (r: { name_en: string; name_ur: string; price: number; max_qty: number }) => Promise<void>;
  withMax?: boolean;
}) {
  const { t } = useI18n();
  const [row, setRow] = useState({ name_en: '', name_ur: '', price: 0, max_qty: 1 });
  return (
    <div>
      <h4 className="font-semibold">{title}</h4>
      <p className="mb-2 text-xs text-stone-500">{hint}</p>
      <div className="divide-y divide-stone-100 rounded-xl ring-1 ring-stone-200">
        {rows.map((r) => (
          <div key={r.id} className="flex items-center gap-2 px-3 py-2 text-sm">
            {render(r)}
            <button onClick={() => confirm(t('admin.confirmDelete')) && onDelete(r)} className="rounded p-1 text-stone-400 hover:text-red-600" aria-label={t('common.delete')}>
              <Icon name="x" className="h-4 w-4" />
            </button>
          </div>
        ))}
        <div className="grid grid-cols-2 gap-2 bg-stone-50 p-2">
          <Input placeholder={t('admin.nameEn')} value={row.name_en} onChange={(e) => setRow({ ...row, name_en: e.target.value })} />
          <Input placeholder={t('admin.nameUr')} dir="rtl" className="font-urdu" value={row.name_ur} onChange={(e) => setRow({ ...row, name_ur: e.target.value })} />
          <MoneyInput value={row.price} onChange={(p) => setRow({ ...row, price: p })} />
          <div className="flex gap-2">
            {withMax && <Input type="number" min={1} max={20} title="max" value={row.max_qty} onChange={(e) => setRow({ ...row, max_qty: Math.max(1, Math.min(20, Number(e.target.value) || 1)) })} className="w-20" />}
            <Button
              className="flex-1"
              size="sm"
              disabled={!row.name_en.trim()}
              onClick={async () => {
                await onAdd({ ...row, name_en: row.name_en.trim(), name_ur: row.name_ur.trim() });
                setRow({ name_en: '', name_ur: '', price: 0, max_qty: 1 });
              }}
            >
              <Icon name="plus" className="h-4 w-4" /> {t('common.add')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
