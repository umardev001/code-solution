/** Kitchen display: New / Preparing / Ready columns, timers, beep on new orders, out-of-stock toggles. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { kitchenTimerLevel, pickLang, type Category, type Item, type Order, type PublicMenu } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { useNow, useStored, useToast, useWakeLock } from '../../lib/hooks';
import { audioReady, autoUnlockAudio, beep, notify, unlockAudio } from '../../lib/sound';
import { orderPlace, useStaffFeed } from '../../lib/staffFeed';
import { StaffShell } from '../../components/StaffShell';
import { Badge, Button, cx, Icon, Sheet, Spinner, Toast, Toggle } from '../../components/ui';

const COLUMNS = [
  { status: 'new', key: 'kitchen.new', accent: 'border-sky-500', head: 'bg-sky-600' },
  { status: 'preparing', key: 'kitchen.preparing', accent: 'border-amber-500', head: 'bg-amber-500' },
  { status: 'ready', key: 'kitchen.ready', accent: 'border-emerald-500', head: 'bg-emerald-600' },
] as const;

export function KitchenBoard() {
  const { t } = useI18n();
  const { session } = useAuth();
  const { toast, show } = useToast();
  const [soundOn, setSoundOn] = useState(audioReady());
  // Staff app: sound works without the first tap
  useEffect(() => {
    void autoUnlockAudio().then(setSoundOn);
  }, []);
  const [stockOpen, setStockOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [stations, setStations] = useState<string[]>([]);
  const [station, setStation] = useStored<string>('qrmenu.kitchen.station', '');
  useEffect(() => {
    if (!session) return;
    api
      .get<{ stations: string[] }>('/stations', { token: session.token })
      .then((r) => setStations(r.stations))
      .catch(() => undefined);
  }, [session]);
  const loadedAt = useRef(Date.now());
  const now = useNow(10_000);
  useWakeLock(true);

  const feed = useStaffFeed({
    statuses: 'new,preparing,ready',
    deviceName: `Kitchen screen (${session?.user.name ?? ''})`,
    onEvent: (e) => {
      const forMe = (o: Order) => !station || o.items.some((li) => !li.cancelled && li.station === station);
      if ((e.type === 'order.created' || e.type === 'order.updated') && (e.data as Order).status === 'new' && forMe(e.data as Order)) {
        beep('order');
        const o = e.data as Order;
        notify(t('kitchen.title'), `${t('common.table')} ${o.table_label ?? ''} · #${o.day_no}`);
      }
    },
  });

  const byStatus = useMemo(() => {
    const m: Record<string, Order[]> = { new: [], preparing: [], ready: [] };
    for (const o of feed.orders) if (m[o.status] && (!station || o.items.some((li) => !li.cancelled && li.station === station))) m[o.status].push(o);
    for (const k of Object.keys(m)) m[k].sort((a, b) => (a.accepted_at ?? a.created_at) - (b.accepted_at ?? b.created_at));
    return m;
  }, [feed.orders, station]);

  const setStatus = async (o: Order, status: 'preparing' | 'ready') => {
    setBusy(o.id);
    try {
      const r = await api.patch<{ order: Order }>(`/orders/${o.id}/status`, { status }, { token: session!.token });
      feed.upsertOrder(r.order);
    } catch (e) {
      show(errorText(t, e), 'error');
      feed.reload();
    } finally {
      setBusy(null);
    }
  };

  /** item-level KDS: tick one item ready (the order follows: first tick = preparing, all ticked = ready) */
  const tickItem = async (o: Order, itemId: string, ready: boolean) => {
    setBusy(o.id);
    try {
      const r = await api.patch<{ order: Order }>(`/orders/${o.id}/items/${itemId}`, { ready }, { token: session!.token });
      feed.upsertOrder(r.order);
    } catch (e) {
      show(errorText(t, e), 'error');
      feed.reload();
    } finally {
      setBusy(null);
    }
  };

  return (
    <StaffShell
      dark
      title={t('kitchen.title')}
      live={feed.live}
      actions={
        <>
          {stations.length > 0 && (
            <select
              value={station}
              onChange={(e) => setStation(e.target.value)}
              aria-label={t('kds.station')}
              className="rounded-xl border-0 bg-stone-800 px-3 py-1.5 text-sm font-medium text-stone-100"
            >
              <option value="">{t('kds.allStations')}</option>
              {stations.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          )}
          <button
            onClick={async () => setSoundOn(await unlockAudio())}
            className={cx('flex items-center gap-2 rounded-xl px-3 py-1.5 text-sm font-medium', soundOn ? 'bg-emerald-700/40 text-emerald-200' : 'animate-pulse bg-amber-500 text-stone-900')}
          >
            <Icon name={soundOn ? 'sound' : 'mute'} />
            <span className="hidden sm:inline">{soundOn ? t('kitchen.sound') : t('kitchen.enableSound')}</span>
          </button>
          <button onClick={() => setStockOpen(true)} className="flex items-center gap-2 rounded-xl bg-stone-800 px-3 py-1.5 text-sm font-medium hover:bg-stone-700">
            <Icon name="list" />
            <span className="hidden sm:inline">{t('kitchen.stock')}</span>
          </button>
        </>
      }
    >
      <Toast toast={toast} />
      {feed.loading ? (
        <div className="flex justify-center p-20">
          <Spinner className="h-8 w-8" />
        </div>
      ) : (
        <div className="grid min-h-[calc(100vh-56px)] grid-cols-1 gap-3 p-3 md:grid-cols-3">
          {COLUMNS.map((col) => (
            <section key={col.status} className="flex min-h-0 flex-col rounded-2xl bg-stone-800/60">
              <div className={cx('flex items-center justify-between rounded-t-2xl px-4 py-2.5 font-semibold text-white', col.head)}>
                <span>{t(col.key as TKey)}</span>
                <span className="font-num rounded-full bg-black/20 px-2.5 py-0.5 text-sm">{byStatus[col.status].length}</span>
              </div>
              <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3">
                {byStatus[col.status].length === 0 && <p className="py-10 text-center text-stone-500">{t('kitchen.empty')}</p>}
                {byStatus[col.status].map((o) => (
                  <OrderCard
                    key={o.id}
                    order={o}
                    now={now}
                    station={station}
                    fresh={o.created_at > loadedAt.current && o.status === 'new'}
                    accent={col.accent}
                    busy={busy === o.id}
                    onStatus={(s) => setStatus(o, s)}
                    onItem={(id, ready) => tickItem(o, id, ready)}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
      {stockOpen && <StockSheet onClose={() => setStockOpen(false)} />}
    </StaffShell>
  );
}

function OrderCard({
  order: o,
  now,
  station,
  fresh,
  accent,
  busy,
  onStatus,
  onItem,
}: {
  order: Order;
  now: number;
  station: string;
  fresh: boolean;
  accent: string;
  busy: boolean;
  onStatus: (s: 'preparing' | 'ready') => void;
  onItem: (itemId: string, ready: boolean) => void;
}) {
  const tickable = o.status === 'new' || o.status === 'preparing' || o.status === 'ready';
  const { t, lang } = useI18n();
  const since = o.accepted_at ?? o.created_at;
  const mins = Math.max(0, Math.floor((now - since) / 60_000));
  const level = kitchenTimerLevel(now - since);
  return (
    <article className={cx('rounded-xl border-s-4 bg-white text-stone-900 shadow', accent, fresh && 'flash')}>
      <div className="flex items-start justify-between gap-2 px-3 pt-3">
        <div>
          <div className="font-num text-2xl font-bold leading-none">#{o.day_no}</div>
          <div className="mt-1 font-semibold">{orderPlace(o, t)}</div>
        </div>
        <div className="flex flex-col items-end gap-1">
          <span
            className={cx(
              'font-num flex items-center gap-1 rounded-lg px-2 py-1 text-sm font-semibold',
              level === 'late' ? 'bg-red-600 text-white' : level === 'warning' ? 'bg-yellow-300 text-yellow-950' : 'bg-stone-100 text-stone-700',
            )}
          >
            <Icon name="clock" className="h-4 w-4" />
            {mins} {t('common.minutes')}
          </span>
          <div className="flex gap-1">
            {o.is_addon && <Badge color="violet">ADD-ON</Badge>}
            <Badge color={o.source === 'qr' ? 'blue' : 'stone'}>{o.source === 'qr' ? t('kitchen.qr') : (o.created_by_name ?? o.source)}</Badge>
          </div>
        </div>
      </div>
      <ul className="mt-2 space-y-1 px-3" title={tickable ? t('kds.itemReady') : undefined}>
        {o.items.map((li) => (
          <li
            key={li.id}
            onClick={tickable && !li.cancelled && !busy ? () => onItem(li.id, !li.ready_at) : undefined}
            className={cx(
              'rounded-lg px-1 text-[15px]',
              li.cancelled && 'text-stone-400 line-through',
              tickable && !li.cancelled && 'cursor-pointer select-none hover:bg-stone-50',
              !!li.ready_at && !li.cancelled && 'bg-emerald-50 text-emerald-900',
              station && li.station !== station && 'opacity-40',
            )}
          >
            {!!li.ready_at && !li.cancelled ? (
              <span className="me-1 inline-block min-w-7 rounded bg-emerald-600 px-1.5 text-center font-bold text-white">✓</span>
            ) : (
              <span className="font-num me-1 inline-block min-w-7 rounded bg-stone-900 px-1.5 text-center font-bold text-white">{li.qty}</span>
            )}
            <span className={cx('font-medium', !!li.ready_at && !li.cancelled && 'line-through decoration-emerald-600/60')}>
              {!!li.ready_at && !li.cancelled && <span className="font-num">{li.qty}× </span>}
              {pickLang(li.name_en, li.name_ur, lang)}
            </span>
            {li.station && !station && <span className="ms-1 rounded bg-stone-100 px-1 text-[10px] uppercase text-stone-500">{li.station}</span>}
            {li.variant && <span className="text-stone-600"> · {pickLang(li.variant.name_en, li.variant.name_ur, lang)}</span>}
            {li.addons.map((a) => (
              <div key={a.id} className="ms-9 text-sm text-stone-600">
                + {pickLang(a.name_en, a.name_ur, lang)}
                {a.qty > 1 && <span className="font-num"> ×{a.qty}</span>}
              </div>
            ))}
            {li.note && <div className="ms-9 rounded bg-amber-100 px-1.5 text-sm font-medium text-amber-900">⚑ {li.note}</div>}
          </li>
        ))}
      </ul>
      {o.note && <div className="mx-3 mt-2 rounded-lg bg-amber-100 px-2 py-1 text-sm font-medium text-amber-900">{o.note}</div>}
      <div className="mt-3 flex gap-2 border-t border-stone-100 p-2">
        {o.status === 'new' && (
          <>
            <Button className="flex-1" variant="dark" disabled={busy} onClick={() => onStatus('preparing')}>
              <Icon name="fire" /> {t('kitchen.start')}
            </Button>
            <Button variant="success" disabled={busy} onClick={() => onStatus('ready')} title={t('kitchen.markReady')}>
              <Icon name="check" />
            </Button>
          </>
        )}
        {o.status === 'preparing' && (
          <Button className="flex-1" variant="success" size="lg" disabled={busy} onClick={() => onStatus('ready')}>
            <Icon name="check" /> {t('kitchen.markReady')}
          </Button>
        )}
        {o.status === 'ready' && (
          <Button className="flex-1" variant="secondary" size="sm" disabled={busy} onClick={() => onStatus('preparing')}>
            ↺ {t('kitchen.undo')}
          </Button>
        )}
      </div>
    </article>
  );
}

function StockSheet({ onClose }: { onClose: () => void }) {
  const { t, lang } = useI18n();
  const { session } = useAuth();
  const [items, setItems] = useState<Item[] | null>(null);
  const [cats, setCats] = useState<Category[]>([]);
  const [q, setQ] = useState('');
  const { toast, show } = useToast();
  useEffect(() => {
    const token = session!.token;
    Promise.all([api.get<{ items: Item[] }>(`/items?lang=${lang}`, { token }), api.get<PublicMenu>(`/public/menu?lang=${lang}`)])
      .then(([i, m]) => {
        setItems(i.items);
        setCats(m.categories);
      })
      .catch((e) => show(errorText(t, e), 'error'));
  }, [session, lang, show, t]);

  const toggle = async (it: Item, available: boolean) => {
    setItems((l) => l?.map((x) => (x.id === it.id ? { ...x, available } : x)) ?? null);
    try {
      await api.patch(`/items/${it.id}/availability`, { available }, { token: session!.token });
    } catch (e) {
      setItems((l) => l?.map((x) => (x.id === it.id ? { ...x, available: !available } : x)) ?? null);
      show(errorText(t, e), 'error');
    }
  };

  const filtered = (items ?? []).filter((i) => !q || `${i.name_en} ${i.name_ur}`.toLowerCase().includes(q.toLowerCase()));
  const out = filtered.filter((i) => !i.available).length;
  return (
    <Sheet open onClose={onClose} title={`${t('kitchen.stock')}${out ? ` (${out})` : ''}`} wide>
      <Toast toast={toast} />
      {!items ? (
        <div className="flex justify-center p-10">
          <Spinner />
        </div>
      ) : (
        <>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('menu.search')} className="mb-3 w-full rounded-xl border border-stone-300 px-3 py-2" />
          {cats.map((c) => {
            const list = filtered.filter((i) => i.category_id === c.id);
            if (!list.length) return null;
            return (
              <div key={c.id} className="mb-4">
                <h4 className="mb-1 text-sm font-semibold uppercase tracking-wide text-stone-500">{pickLang(c.name_en, c.name_ur, lang)}</h4>
                <div className="divide-y divide-stone-100 rounded-xl ring-1 ring-stone-200">
                  {list.map((i) => (
                    <div key={i.id} className={cx('flex items-center justify-between px-3 py-2', !i.available && 'bg-red-50')}>
                      <span className={cx(!i.available && 'text-red-700')}>{pickLang(i.name_en, i.name_ur, lang)}</span>
                      <Toggle checked={i.available} onChange={(v) => toggle(i, v)} label={i.available ? '' : t('menu.outOfStock')} />
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </>
      )}
    </Sheet>
  );
}
