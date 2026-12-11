/**
 * Customer menu: /t/:table?k=<qr_token>
 * Scan QR -> join the table -> browse -> cart -> place order -> live status -> call staff.
 * Prices shown here are only for display; the server always prices from its database.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import {
  lineTotal,
  lineUnitPrice,
  MAX_ITEMS_PER_ORDER,
  pickLang,
  type Category,
  type Item,
  type PublicMenu,
  type PublicBill,
  type PublicOrder,
  type ServerEvent,
  type SessionJoinResponse,
} from '@qrmenu/shared';
import { api, ApiError, randomId } from '../../lib/api';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { useLive } from '../../lib/live';
import { useStored, useToast } from '../../lib/hooks';
import { Badge, Button, cx, FoodTile, Icon, LangButton, LiveDot, Money, Sheet, Spinner, Stepper, Textarea, Toast } from '../../components/ui';

export interface CartLine {
  key: string;
  item_id: string;
  variant_id: string | null;
  addons: { addon_id: string; qty: number }[];
  qty: number;
  note: string;
}

interface Joined {
  token: string;
  expires_at: number;
  session_id: string | null;
  table_id: string;
  k: string;
}

type JoinState = 'joining' | 'ok' | 'missing' | 'invalid' | 'error';

const TAG_COLORS: Record<string, 'red' | 'green' | 'amber' | 'blue' | 'violet'> = { spicy: 'red', veg: 'green', new: 'blue', popular: 'amber', chef_special: 'violet' };

export function CustomerMenu() {
  const { table = '' } = useParams();
  const [params] = useSearchParams();
  const kParam = params.get('k');
  const { t, lang } = useI18n();
  const { toast, show } = useToast();

  const [menu, setMenu] = useState<PublicMenu | null>(null);
  const [menuError, setMenuError] = useState<unknown>(null);
  const [joined, setJoined] = useStored<Joined | null>(`qrmenu.join.${table}`, null);
  const [joinState, setJoinState] = useState<JoinState>('joining');
  const [cart, setCart] = useStored<CartLine[]>(`qrmenu.cart.${table}`, []);
  const [orders, setOrders] = useState<PublicOrder[]>([]);
  const [query, setQuery] = useState('');
  const [activeCat, setActiveCat] = useState<string | null>(null);
  const [openItem, setOpenItem] = useState<Item | null>(null);
  const [sheet, setSheet] = useState<'cart' | 'orders' | 'call' | 'bill' | null>(null);
  const [badItems, setBadItems] = useState<Set<string>>(new Set());

  // ---------- menu ----------
  const loadMenu = useCallback(async () => {
    try {
      const m = await api.get<PublicMenu>(`/public/menu?lang=${lang}`);
      setMenu(m);
      setMenuError(null);
    } catch (e) {
      setMenuError(e);
    }
  }, [lang]);
  useEffect(() => {
    loadMenu();
  }, [loadMenu]);

  // ---------- join the table ----------
  const join = useCallback(
    async (k: string): Promise<Joined | null> => {
      try {
        const r = await api.post<SessionJoinResponse>('/public/session/join', { table, qr_token: k });
        const j: Joined = { token: r.session_token, expires_at: r.expires_at, session_id: r.session_id, table_id: r.table.id, k };
        setJoined(j);
        setJoinState('ok');
        return j;
      } catch (e) {
        const code = (e as ApiError).code;
        setJoinState(code === 'INVALID_QR' || code === 'NOT_FOUND' ? 'invalid' : 'error');
        setJoined(null);
        return null;
      }
    },
    [table, setJoined],
  );

  useEffect(() => {
    const stored = joined && joined.expires_at > Date.now() ? joined : null;
    if (kParam && (!stored || stored.k !== kParam)) join(kParam);
    else if (stored) setJoinState('ok');
    else setJoinState('missing');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kParam, table]);

  const token = joinState === 'ok' ? (joined?.token ?? null) : null;

  /** The token stopped working (session closed / expired): get a fresh one with the stored QR key. */
  const rejoin = useCallback(async () => {
    const k = joined?.k ?? kParam;
    setOrders([]);
    if (!k) {
      setJoined(null);
      setJoinState('missing');
      return null;
    }
    return join(k);
  }, [joined, kParam, join, setJoined]);

  // ---------- my orders ----------
  const loadOrders = useCallback(async () => {
    if (!token) return;
    try {
      const r = await api.get<{ orders: PublicOrder[] }>('/public/orders', { token });
      setOrders(r.orders);
    } catch (e) {
      if ((e as ApiError).code === 'SESSION_CLOSED' || (e as ApiError).code === 'UNAUTHORIZED' || (e as ApiError).code === 'TOKEN_EXPIRED') {
        show(t('session.closed'));
        rejoin();
      }
    }
  }, [token, rejoin, show, t]);
  useEffect(() => {
    loadOrders();
    const i = setInterval(loadOrders, 30_000);
    return () => clearInterval(i);
  }, [loadOrders]);

  const upsertOrder = (o: PublicOrder) =>
    setOrders((list) => {
      const i = list.findIndex((x) => x.id === o.id);
      if (i === -1) return [o, ...list];
      const next = list.slice();
      next[i] = o;
      return next;
    });

  const live = useLive({
    query: token ? { session_token: token } : {},
    onEvent: (e: ServerEvent) => {
      if (e.type === 'menu.updated') loadMenu();
      else if (e.type === 'order.created' || e.type === 'order.updated' || e.type === 'order.cancelled') upsertOrder(e.data as PublicOrder);
    },
    onResync: () => {
      loadMenu();
      loadOrders();
    },
    onError: (code) => {
      if (code === 'SESSION_CLOSED' || code === 'TOKEN_EXPIRED' || code === 'UNAUTHORIZED') rejoin();
    },
  });

  // ---------- derived ----------
  const items = menu?.items ?? [];
  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const categories = useMemo(() => (menu?.categories ?? []).filter((c) => items.some((i) => i.category_id === c.id)), [menu, items]);
  const q = query.trim().toLowerCase();
  const visible = useMemo(
    () => (q ? items.filter((i) => `${i.name_en} ${i.name_ur} ${i.desc_en} ${i.desc_ur}`.toLowerCase().includes(q)) : items),
    [items, q],
  );

  const priceOf = useCallback(
    (l: CartLine) => {
      const item = itemById.get(l.item_id);
      if (!item) return 0;
      const v = item.variants.find((x) => x.id === l.variant_id);
      const addons = l.addons.map((a) => ({ price: item.addons.find((x) => x.id === a.addon_id)?.price ?? 0, qty: a.qty }));
      return lineTotal(lineUnitPrice(item.base_price, v?.price ?? null, addons), l.qty);
    },
    [itemById],
  );
  const cartCount = cart.reduce((s, l) => s + l.qty, 0);
  const cartTotal = cart.reduce((s, l) => s + priceOf(l), 0);
  const currency = menu?.restaurant.currency ?? 'Rs';
  const activeOrders = orders.filter((o) => ['pending_approval', 'new', 'preparing', 'ready'].includes(o.status)).length;

  // ---------- scroll spy for category chips ----------
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});
  useEffect(() => {
    if (q) return;
    const obs = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) setActiveCat(top.target.getAttribute('data-cat'));
      },
      { rootMargin: '-120px 0px -60% 0px' },
    );
    Object.values(sectionRefs.current).forEach((el) => el && obs.observe(el));
    return () => obs.disconnect();
  }, [categories, q]);

  const scrollTo = (id: string) => {
    const el = sectionRefs.current[id];
    if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 110, behavior: 'smooth' });
  };

  // ---------- render ----------
  if (!menu) {
    return (
      <div className="flex min-h-full flex-col items-center justify-center gap-4 p-8 text-center">
        {menuError ? (
          <>
            <p className="text-stone-700">{errorText(t, menuError)}</p>
            <Button onClick={loadMenu}>{t('common.retry')}</Button>
          </>
        ) : (
          <Spinner className="h-8 w-8 text-brand-600" />
        )}
      </div>
    );
  }

  const r = menu.restaurant;
  const canOrder = joinState === 'ok' && !!token;

  return (
    <div className="mx-auto min-h-full max-w-2xl bg-stone-50 pb-28">
      <Toast toast={toast} />

      {/* header */}
      <header className="bg-gradient-to-br from-brand-800 to-brand-600 px-4 pb-5 pt-4 text-white">
        <div className="flex items-center justify-between gap-2">
          <LiveDot status={live} />
          <LangButton className="text-stone-800" />
        </div>
        <div className="mt-3 flex items-center gap-3">
          {r.logo_url ? (
            <img src={r.logo_url} alt="" className="h-14 w-14 rounded-2xl bg-white object-contain p-1" />
          ) : (
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white/15 text-2xl font-bold">{r.name.charAt(0)}</div>
          )}
          <div className="min-w-0">
            <h1 className="break-words text-xl font-semibold">{pickLang(r.name, r.name_ur, lang)}</h1>
            <p className="text-sm text-white/85">
              {t('common.table')} <span className="font-num font-semibold">{table}</span>
            </p>
          </div>
        </div>
      </header>

      {joinState !== 'ok' && joinState !== 'joining' && (
        <div className={cx('mx-4 mt-4 rounded-2xl p-4 text-sm', joinState === 'invalid' ? 'bg-red-50 text-red-800 ring-1 ring-red-200' : 'bg-amber-50 text-amber-900 ring-1 ring-amber-200')}>
          {joinState === 'invalid' ? t('qr.invalid') : joinState === 'missing' ? t('qr.missing') : t('err.NETWORK')}
          {joinState === 'error' && kParam && (
            <Button size="sm" variant="secondary" className="ms-3" onClick={() => join(kParam)}>
              {t('common.retry')}
            </Button>
          )}
        </div>
      )}

      {/* search + category chips */}
      <div className="sticky top-0 z-20 bg-stone-50/95 px-4 pb-2 pt-3 backdrop-blur">
        <div className="relative">
          <Icon name="search" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-stone-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('menu.search')}
            className="w-full rounded-2xl border border-stone-200 bg-white py-2.5 pe-3 ps-10 outline-none focus:border-brand-500"
          />
        </div>
        {!q && (
          <div className="no-scrollbar -mx-4 mt-2 flex gap-2 overflow-x-auto px-4">
            {categories.map((c) => (
              <button
                key={c.id}
                onClick={() => scrollTo(c.id)}
                className={cx('shrink-0 rounded-full px-4 py-1.5 text-sm font-medium transition', activeCat === c.id ? 'bg-brand-600 text-white' : 'bg-white text-stone-700 ring-1 ring-stone-200')}
              >
                {pickLang(c.name_en, c.name_ur, lang)}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* items */}
      <main className="px-4">
        {q ? (
          visible.length ? (
            <div className="mt-2 grid gap-3">
              {visible.map((i) => (
                <ItemCard key={i.id} item={i} currency={currency} onOpen={() => setOpenItem(i)} />
              ))}
            </div>
          ) : (
            <p className="py-16 text-center text-stone-500">{t('menu.noResults')}</p>
          )
        ) : (
          categories.map((c: Category) => (
            <section key={c.id} data-cat={c.id} ref={(el) => void (sectionRefs.current[c.id] = el)} className="pt-4">
              <h2 className="mb-2 text-lg font-semibold text-stone-800">{pickLang(c.name_en, c.name_ur, lang)}</h2>
              <div className="grid gap-3">
                {items
                  .filter((i) => i.category_id === c.id)
                  .map((i) => (
                    <ItemCard key={i.id} item={i} currency={currency} onOpen={() => setOpenItem(i)} />
                  ))}
              </div>
            </section>
          ))
        )}
      </main>

      {/* bottom bar */}
      <div className="fixed inset-x-0 bottom-0 z-30 mx-auto flex max-w-2xl items-center gap-2 border-t border-stone-200 bg-white/95 p-3 backdrop-blur" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
        <button onClick={() => setSheet('call')} disabled={!canOrder} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-stone-100 text-stone-700 disabled:opacity-40" aria-label={t('call.button')}>
          <Icon name="bell" />
        </button>
        <button onClick={() => setSheet('orders')} disabled={!canOrder} aria-label={t('orders.title')} className="relative flex h-12 shrink-0 items-center gap-2 rounded-xl bg-stone-100 px-3 text-sm font-medium text-stone-700 disabled:opacity-40">
          <Icon name="receipt" />
          <span className="hidden sm:inline">{t('orders.title')}</span>
          {activeOrders > 0 && <span className="font-num absolute -end-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-brand-600 px-1 text-xs text-white">{activeOrders}</span>}
        </button>
        <Button className="h-12 flex-1" disabled={cartCount === 0} onClick={() => setSheet('cart')}>
          <Icon name="cart" />
          <span>{t('cart.view')}</span>
          {cartCount > 0 && (
            <span className="font-num rounded-lg bg-white/20 px-2 py-0.5 text-sm">
              {cartCount} · <Money paisa={cartTotal} currency={currency} />
            </span>
          )}
        </Button>
      </div>

      {openItem && (
        <ItemSheet
          item={openItem}
          currency={currency}
          onClose={() => setOpenItem(null)}
          onAdd={(line) => {
            setCart((c) => {
              const same = c.find((x) => x.item_id === line.item_id && x.variant_id === line.variant_id && x.note === line.note && JSON.stringify(x.addons) === JSON.stringify(line.addons));
              if (same) return c.map((x) => (x === same ? { ...x, qty: Math.min(MAX_ITEMS_PER_ORDER, x.qty + line.qty) } : x));
              return [...c, line];
            });
            setOpenItem(null);
          }}
        />
      )}

      <CartSheet
        open={sheet === 'cart'}
        onClose={() => setSheet(null)}
        cart={cart}
        setCart={setCart}
        itemById={itemById}
        priceOf={priceOf}
        currency={currency}
        taxInclusive={r.tax_inclusive}
        badItems={badItems}
        canOrder={canOrder}
        place={async (note, clientOrderId) => {
          const body = {
            items: cart.map((l) => ({ item_id: l.item_id, variant_id: l.variant_id, addons: l.addons, qty: l.qty, ...(l.note ? { note: l.note } : {}) })),
            ...(note.trim() ? { note: note.trim() } : {}),
            client_order_id: clientOrderId,
          };
          try {
            const res = await api.post<{ order: PublicOrder; session_id: string; session_token: string; expires_at: number }>('/public/orders', body, { token });
            setJoined((j) => (j ? { ...j, token: res.session_token, expires_at: res.expires_at, session_id: res.session_id } : j));
            upsertOrder(res.order);
            setCart([]);
            setBadItems(new Set());
            show(res.order.status === 'pending_approval' ? t('cart.placedApproval') : t('cart.placed'));
            setSheet('orders');
            return true;
          } catch (e) {
            const err = e as ApiError;
            if (err.code === 'ITEM_UNAVAILABLE') {
              const ids = ((err.details as { items?: { item_id: string }[] })?.items ?? []).map((x) => x.item_id);
              setBadItems(new Set(ids));
              show(t('cart.unavailable'), 'error');
              loadMenu();
            } else if (err.code === 'RATE_LIMITED') {
              const ms = (err.details as { retry_after_ms?: number })?.retry_after_ms ?? 20_000;
              show(t('cart.wait', { s: Math.ceil(ms / 1000) }), 'error');
            } else if (err.code === 'SESSION_CLOSED' || err.code === 'TOKEN_EXPIRED' || err.code === 'UNAUTHORIZED') {
              show(err.message || t('session.closed'), 'error');
              rejoin();
            } else {
              show(errorText(t, e), 'error');
            }
            return false;
          }
        }}
      />

      <OrdersSheet open={sheet === 'orders'} onClose={() => setSheet(null)} orders={orders} currency={currency} onBill={() => setSheet('bill')} />
      {sheet === 'bill' && token && (
        <BillSheet
          token={token}
          currency={currency}
          onClose={() => setSheet(null)}
          onAskBill={async () => {
            try {
              await api.post('/public/calls', { type: 'bill' }, { token });
              show(t('call.sent'));
              setSheet(null);
            } catch (e) {
              show(errorText(t, e), 'error');
            }
          }}
        />
      )}

      <Sheet open={sheet === 'call'} onClose={() => setSheet(null)} title={t('call.title')}>
        <div className="grid gap-3 pb-2">
          {(
            [
              ['waiter', 'user', 'call.waiter'],
              ['water', 'water', 'call.water'],
              ['bill', 'receipt', 'call.bill'],
            ] as const
          ).map(([type, icon, label]) => (
            <button
              key={type}
              className="flex items-center gap-4 rounded-2xl bg-stone-100 p-4 text-start text-lg font-medium hover:bg-brand-50"
              onClick={async () => {
                try {
                  await api.post('/public/calls', { type }, { token });
                  show(t('call.sent'));
                  setSheet(null);
                } catch (e) {
                  show(errorText(t, e), 'error');
                }
              }}
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-brand-700 shadow-sm">
                <Icon name={icon} />
              </span>
              {t(label as TKey)}
            </button>
          ))}
        </div>
      </Sheet>
    </div>
  );
}

function ItemCard({ item, currency, onOpen }: { item: Item; currency: string; onOpen: () => void }) {
  const { t, lang } = useI18n();
  const name = pickLang(item.name_en, item.name_ur, lang);
  const desc = pickLang(item.desc_en, item.desc_ur, lang);
  const minPrice = item.variants.length ? Math.min(...item.variants.map((v) => v.price)) : item.base_price;
  return (
    <button onClick={onOpen} disabled={!item.available} className={cx('flex w-full gap-3 rounded-2xl bg-white p-3 text-start shadow-sm ring-1 ring-stone-200 transition active:scale-[0.99]', !item.available && 'opacity-55')}>
      {item.image_url ? (
        <img src={item.image_url} alt="" loading="lazy" className="h-24 w-24 shrink-0 rounded-xl object-cover" />
      ) : (
        <FoodTile name={item.name_en} className="h-24 w-24 shrink-0 rounded-xl" />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="font-semibold text-stone-900">{name}</div>
        {desc && <div className={cx('text-sm text-stone-500', lang === 'en' && 'line-clamp-2')}>{desc}</div>}
        <div className="mt-1 flex flex-wrap gap-1">
          {item.tags.map((tag) => (
            <Badge key={tag} color={TAG_COLORS[tag] ?? 'stone'}>
              {t(`tag.${tag}` as TKey)}
            </Badge>
          ))}
        </div>
        <div className="mt-auto flex items-center justify-between pt-1">
          <span className="text-brand-700 font-semibold">
            {item.variants.length > 1 && <span className="me-1 text-xs font-normal text-stone-500">{t('menu.from')}</span>}
            <Money paisa={minPrice} currency={currency} />
          </span>
          {item.available ? (
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-600 text-white shadow-sm">
              <Icon name="plus" className="h-4 w-4" />
            </span>
          ) : (
            <Badge color="red">{t('menu.outOfStock')}</Badge>
          )}
        </div>
      </div>
    </button>
  );
}

export function ItemSheet({ item, currency, onClose, onAdd }: { item: Item; currency: string; onClose: () => void; onAdd: (l: CartLine) => void }) {
  const { t, lang } = useI18n();
  const [variantId, setVariantId] = useState<string | null>(item.variants[0]?.id ?? null);
  const [addons, setAddons] = useState<Record<string, number>>({});
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState('');
  const variant = item.variants.find((v) => v.id === variantId);
  const chosenAddons = item.addons.filter((a) => (addons[a.id] ?? 0) > 0);
  const unit = lineUnitPrice(item.base_price, variant?.price ?? null, chosenAddons.map((a) => ({ price: a.price, qty: addons[a.id] })));
  const desc = pickLang(item.desc_en, item.desc_ur, lang);

  return (
    <Sheet
      open
      onClose={onClose}
      title={pickLang(item.name_en, item.name_ur, lang)}
      footer={
        <div className="flex items-center gap-3">
          <Stepper value={qty} onChange={setQty} min={1} max={MAX_ITEMS_PER_ORDER} />
          <Button
            className="flex-1 whitespace-nowrap px-3"
            size="lg"
            disabled={item.variants.length > 0 && !variant}
            onClick={() =>
              onAdd({
                key: randomId('l'),
                item_id: item.id,
                variant_id: variant?.id ?? null,
                addons: chosenAddons.map((a) => ({ addon_id: a.id, qty: addons[a.id] })),
                qty,
                note: note.trim(),
              })
            }
          >
            <span className="text-base">{t('menu.addToCart')}</span>
            <Money paisa={unit * qty} currency={currency} className="rounded-lg bg-white/20 px-2 py-0.5 text-base" />
          </Button>
        </div>
      }
    >
      {item.image_url && <img src={item.image_url} alt="" className="mb-3 aspect-[4/3] w-full rounded-2xl object-cover" />}
      {desc && <p className="mb-4 text-stone-600">{desc}</p>}

      {item.variants.length > 0 && (
        <div className="mb-5">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="font-semibold">{t('menu.chooseSize')}</h3>
            <Badge color="orange">{t('menu.required')}</Badge>
          </div>
          <div className="grid gap-2">
            {item.variants.map((v) => (
              <label key={v.id} className={cx('flex cursor-pointer items-center justify-between rounded-xl p-3 ring-1', variantId === v.id ? 'bg-brand-50 ring-brand-500' : 'ring-stone-200')}>
                <span className="flex items-center gap-3">
                  <input type="radio" name="variant" checked={variantId === v.id} onChange={() => setVariantId(v.id)} className="accent-brand-600" />
                  {pickLang(v.name_en, v.name_ur, lang)}
                </span>
                <Money paisa={v.price} currency={currency} />
              </label>
            ))}
          </div>
        </div>
      )}

      {item.addons.length > 0 && (
        <div className="mb-5">
          <h3 className="mb-2 font-semibold">{t('menu.addons')}</h3>
          <div className="grid gap-2">
            {item.addons.map((a) => (
              <div key={a.id} className={cx('flex items-center justify-between gap-2 rounded-xl p-3 ring-1 ring-stone-200', !a.available && 'opacity-50')}>
                <div>
                  <div>{pickLang(a.name_en, a.name_ur, lang)}</div>
                  <div className="text-sm text-stone-500">
                    + <Money paisa={a.price} currency={currency} />
                    {!a.available && <span className="ms-2 text-red-600">{t('menu.outOfStock')}</span>}
                  </div>
                </div>
                <Stepper size="sm" value={addons[a.id] ?? 0} max={a.available ? a.max_qty : 0} onChange={(n) => setAddons((x) => ({ ...x, [a.id]: n }))} />
              </div>
            ))}
          </div>
        </div>
      )}

      <label className="block">
        <span className="mb-1 block text-sm font-medium text-stone-700">{t('menu.itemNote')}</span>
        <Textarea rows={2} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
    </Sheet>
  );
}

function CartSheet(p: {
  open: boolean;
  onClose: () => void;
  cart: CartLine[];
  setCart: (fn: (c: CartLine[]) => CartLine[]) => void;
  itemById: Map<string, Item>;
  priceOf: (l: CartLine) => number;
  currency: string;
  taxInclusive: boolean;
  badItems: Set<string>;
  canOrder: boolean;
  place: (note: string, clientOrderId: string) => Promise<boolean>;
}) {
  const { t, lang } = useI18n();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // one id per cart: a retry after a WiFi drop returns the same order instead of a double order
  const clientId = useRef<string>(randomId('o'));
  const total = p.cart.reduce((s, l) => s + p.priceOf(l), 0);
  const count = p.cart.reduce((s, l) => s + l.qty, 0);

  const setQty = (key: string, qty: number) => p.setCart((c) => (qty <= 0 ? c.filter((l) => l.key !== key) : c.map((l) => (l.key === key ? { ...l, qty } : l))));

  return (
    <Sheet
      open={p.open}
      onClose={p.onClose}
      title={t('cart.title')}
      footer={
        p.cart.length > 0 && (
          <div>
            <div className="mb-1 flex items-center justify-between text-lg font-semibold">
              <span>{t('common.total')}</span>
              <Money paisa={total} currency={p.currency} />
            </div>
            <p className="mb-3 text-xs text-stone-500">{p.taxInclusive ? t('cart.taxIncluded') : t('cart.taxNote')}</p>
            <Button
              size="lg"
              className="w-full"
              disabled={busy || !p.canOrder || count > MAX_ITEMS_PER_ORDER}
              onClick={async () => {
                setBusy(true);
                const ok = await p.place(note, clientId.current);
                setBusy(false);
                if (ok) {
                  setNote('');
                  clientId.current = randomId('o');
                }
              }}
            >
              {busy ? <Spinner /> : <Icon name="check" />}
              {busy ? t('cart.placing') : t('cart.place')}
            </Button>
          </div>
        )
      }
    >
      {p.cart.length === 0 ? (
        <p className="py-10 text-center text-stone-500">{t('cart.empty')}</p>
      ) : (
        <div className="grid gap-3">
          {p.cart.map((l) => {
            const item = p.itemById.get(l.item_id);
            if (!item) return null;
            const v = item.variants.find((x) => x.id === l.variant_id);
            const bad = p.badItems.has(l.item_id) || !item.available;
            return (
              <div key={l.key} className={cx('rounded-xl p-3 ring-1', bad ? 'bg-red-50 ring-red-300' : 'ring-stone-200')}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium">
                      {pickLang(item.name_en, item.name_ur, lang)}
                      {v && <span className="text-stone-500"> · {pickLang(v.name_en, v.name_ur, lang)}</span>}
                    </div>
                    {l.addons.map((a) => {
                      const ad = item.addons.find((x) => x.id === a.addon_id);
                      return ad ? (
                        <div key={a.addon_id} className="text-sm text-stone-500">
                          + {pickLang(ad.name_en, ad.name_ur, lang)} {a.qty > 1 && <span className="font-num">×{a.qty}</span>}
                        </div>
                      ) : null;
                    })}
                    {l.note && <div className="text-sm italic text-stone-500">“{l.note}”</div>}
                    {bad && <div className="text-sm font-medium text-red-700">{t('menu.outOfStock')}</div>}
                  </div>
                  <Money paisa={p.priceOf(l)} currency={p.currency} className="font-semibold" />
                </div>
                <div className="mt-2 flex justify-end">
                  <Stepper size="sm" value={l.qty} min={0} max={MAX_ITEMS_PER_ORDER} onChange={(n) => setQty(l.key, n)} />
                </div>
              </div>
            );
          })}
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-stone-700">{t('cart.orderNote')}</span>
            <Textarea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          {count > MAX_ITEMS_PER_ORDER && <p className="text-sm text-red-700">Max {MAX_ITEMS_PER_ORDER}</p>}
        </div>
      )}
    </Sheet>
  );
}

const STEPS = ['received', 'preparing', 'ready', 'served'] as const;

/** Running bill of the table (GET /public/bill): the same numbers the cashier will print. */
function BillSheet({ token, currency, onClose, onAskBill }: { token: string; currency: string; onClose: () => void; onAskBill: () => void }) {
  const { t, lang } = useI18n();
  const [bill, setBill] = useState<PublicBill | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    api
      .get<PublicBill>('/public/bill', { token })
      .then(setBill)
      .catch(setErr);
  }, [token]);
  const b = bill?.breakdown;
  const row = (label: string, paisa: number, cls = '') => (
    <div className={cx('flex justify-between', cls)}>
      <span>{label}</span>
      <Money paisa={paisa} currency={currency} />
    </div>
  );
  return (
    <Sheet
      open
      onClose={onClose}
      title={bill?.bill_no ? `${t('cbill.title')} · #${bill.bill_no}` : t('cbill.title')}
      footer={
        bill && bill.status === 'running' ? (
          <Button className="w-full" variant="secondary" onClick={onAskBill}>
            <Icon name="receipt" /> {t('cbill.askBill')}
          </Button>
        ) : undefined
      }
    >
      {err ? (
        <p className="py-8 text-center text-red-700">{errorText(t, err)}</p>
      ) : !bill || !b ? (
        <div className="flex justify-center p-8">
          <Spinner />
        </div>
      ) : bill.status === 'empty' ? (
        <p className="py-10 text-center text-stone-500">{t('cbill.empty')}</p>
      ) : (
        <div className="grid gap-3">
          <p className={cx('rounded-xl p-3 text-sm', bill.status === 'paid' ? 'bg-emerald-50 text-emerald-900' : bill.status === 'printed' ? 'bg-violet-50 text-violet-900' : 'bg-amber-50 text-amber-900')}>
            {bill.status === 'paid' ? t('cbill.paidNote') : bill.status === 'printed' ? t('cbill.printed', { n: bill.bill_no ?? '' }) : t('cbill.running')}
          </p>
          <ul className="divide-y divide-stone-100 text-sm">
            {bill.lines.map((l, i) => (
              <li key={i} className="flex justify-between gap-2 py-1.5">
                <span>
                  <span className="font-num">{l.qty}×</span> {pickLang(l.name_en, l.name_ur, lang)}
                  {l.variant_en && <span className="text-stone-500"> · {pickLang(l.variant_en, l.variant_ur ?? '', lang)}</span>}
                  {l.addons.length > 0 && <span className="text-stone-500"> + {l.addons.map((a) => pickLang(a.name_en, a.name_ur, lang)).join(', ')}</span>}
                </span>
                <Money paisa={l.amount} currency={currency} />
              </li>
            ))}
          </ul>
          <div className="grid gap-0.5 border-t border-stone-200 pt-2 text-sm">
            {row(t('bill.subtotal'), b.subtotal)}
            {b.discount_amount > 0 && row(t('bill.discount'), -b.discount_amount, 'text-emerald-700')}
            {b.service_charge > 0 && row(t('bill.serviceCharge'), b.service_charge)}
            {b.tax_added > 0 && row(t('bill.tax'), b.tax_added)}
            {b.rounding !== 0 && row(t('bill.rounding'), b.rounding, 'text-stone-500')}
            {row(t('bill.total'), b.total, 'mt-1 border-t-2 border-double border-stone-300 pt-1 text-base font-semibold')}
            {b.tax_included > 0 && row(t('bill.taxInside'), b.tax_included, 'text-xs text-stone-500')}
            {bill.paid > 0 && row(t('cbill.paid'), bill.paid, 'text-emerald-700')}
            {bill.paid > 0 && bill.balance > 0 && row(t('cbill.balance'), bill.balance, 'font-semibold')}
          </div>
        </div>
      )}
    </Sheet>
  );
}

function OrdersSheet({ open, onClose, orders, currency, onBill }: { open: boolean; onClose: () => void; orders: PublicOrder[]; currency: string; onBill: () => void }) {
  const { t, lang } = useI18n();
  const sorted = [...orders].sort((a, b) => b.created_at - a.created_at);
  const runningTotal = orders.filter((o) => o.status !== 'rejected' && o.status !== 'cancelled').reduce((s, o) => s + o.total, 0);
  return (
    <Sheet open={open} onClose={onClose} title={t('orders.title')}>
      {sorted.length === 0 ? (
        <p className="py-10 text-center text-stone-500">{t('orders.none')}</p>
      ) : (
        <div className="grid gap-4">
          {sorted.map((o) => {
            const step = o.status === 'pending_approval' ? -1 : o.status === 'new' ? 0 : STEPS.indexOf(o.status as (typeof STEPS)[number]);
            const dead = o.status === 'rejected' || o.status === 'cancelled';
            return (
              <div key={o.id} className="rounded-2xl p-4 ring-1 ring-stone-200">
                <div className="flex items-center justify-between">
                  <div className="font-semibold">
                    {t('orders.number', { n: o.day_no })}
                    {o.is_addon && (
                      <Badge color="violet" className="ms-2">
                        {t('orders.addon')}
                      </Badge>
                    )}
                  </div>
                  <Badge color={dead ? 'red' : o.status === 'ready' ? 'green' : o.status === 'pending_approval' ? 'amber' : 'orange'}>{t(`status.${o.status}` as TKey)}</Badge>
                </div>
                {!dead ? (
                  <div className="my-3 flex items-center">
                    {STEPS.map((s, i) => (
                      <div key={s} className="flex flex-1 items-center last:flex-none">
                        <div className={cx('flex h-7 w-7 items-center justify-center rounded-full text-xs', i <= step ? 'bg-emerald-500 text-white' : 'bg-stone-200 text-stone-500')}>
                          {i <= step ? <Icon name="check" className="h-4 w-4" /> : <span className="font-num">{i + 1}</span>}
                        </div>
                        {i < STEPS.length - 1 && <div className={cx('mx-1 h-1 flex-1 rounded', i < step ? 'bg-emerald-500' : 'bg-stone-200')} />}
                      </div>
                    ))}
                  </div>
                ) : (
                  o.cancel_reason && <p className="my-2 text-sm text-red-700">{o.cancel_reason}</p>
                )}
                {!dead && (
                  <div className="mb-2 flex justify-between text-[11px] text-stone-500">
                    {STEPS.map((s) => (
                      <span key={s}>{t(`status.${s}` as TKey)}</span>
                    ))}
                  </div>
                )}
                <ul className="divide-y divide-stone-100 text-sm">
                  {o.items.map((li) => (
                    <li key={li.id} className={cx('flex justify-between gap-2 py-1.5', li.cancelled && 'text-stone-400 line-through')}>
                      <span>
                        <span className="font-num">{li.qty}×</span> {pickLang(li.name_en, li.name_ur, lang)}
                        {li.variant && <span className="text-stone-500"> · {pickLang(li.variant.name_en, li.variant.name_ur, lang)}</span>}
                      </span>
                      <Money paisa={li.line_total} currency={currency} />
                    </li>
                  ))}
                </ul>
                <div className="mt-2 flex justify-between border-t border-stone-100 pt-2 font-semibold">
                  <span>{t('common.total')}</span>
                  <Money paisa={o.total} currency={currency} />
                </div>
              </div>
            );
          })}
          <div className="flex justify-between rounded-2xl bg-brand-50 p-4 font-semibold text-brand-900">
            <span>{t('waiter.sessionTotal')}</span>
            <Money paisa={runningTotal} currency={currency} />
          </div>
          <Button variant="secondary" onClick={onBill}>
            <Icon name="receipt" /> {t('cbill.open')}
          </Button>
        </div>
      )}
    </Sheet>
  );
}
