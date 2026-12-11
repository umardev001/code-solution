import { beforeAll, describe, expect, it } from 'vitest';
import { PublicMenuSchema } from '@qrmenu/shared';
import { API, expectOk, expectSchema, Fixture, get, patch, put, reset } from '../lib/api';

let fx: Fixture;
beforeAll(async () => {
  fx = await reset();
});

describe('GET /public/menu', () => {
  it('restaurant info, categories, items, variants, add-ons (English)', async () => {
    const res = await get('/public/menu');
    expectOk(res);
    const menu = expectSchema(PublicMenuSchema, res.body);
    expect(menu.lang).toBe('en');
    expect(menu.restaurant.name).toBe('City Cafe & Grill');
    expect(menu.restaurant.currency).toBe('Rs');
    expect(menu.categories.map((c) => c.name)).toEqual(['BBQ', 'Karahi', 'Burgers', 'Pizza', 'Drinks', 'Desserts']);
    const pizza = menu.items.find((i) => i.name_en === 'Chicken Fajita Pizza')!;
    expect(pizza.variants.map((v) => [v.name_en, v.price])).toEqual([['Small', 75000], ['Medium', 135000], ['Large', 185000]]);
    expect(pizza.addons.map((a) => a.name_en).sort()).toEqual(['Extra Cheese', 'Olives']);
    expect(pizza.tags).toContain('popular');
    // money is integer paisa everywhere
    for (const i of menu.items) expect(Number.isInteger(i.base_price)).toBe(true);
  });

  it('?lang=ur gives Urdu names', async () => {
    const menu = expectSchema(PublicMenuSchema, (await get('/public/menu?lang=ur')).body);
    expect(menu.lang).toBe('ur');
    expect(menu.categories[0].name).toBe('باربی کیو');
    expect(menu.items.find((i) => i.name_en === 'Kheer')!.name).toBe('کھیر');
    expect(menu.items.find((i) => i.name_en === 'Kheer')!.name_en).toBe('Kheer');
  });

  it('supports ETag: unchanged menu -> 304, so phones use their cache', async () => {
    const first = await fetch(`${API}/public/menu?lang=en`);
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    const second = await fetch(`${API}/public/menu?lang=en`, { headers: { 'if-none-match': etag! } });
    expect(second.status).toBe(304);
  });

  it('out-of-stock item disappears from the menu at once (and the ETag changes)', async () => {
    const etag = (await fetch(`${API}/public/menu?lang=en`)).headers.get('etag');
    const kheer = fx.item('Kheer');
    expectOk(await patch(`/items/${kheer.id}/availability`, { available: false }, { token: await fx.token('kitchen') }));
    const res = await fetch(`${API}/public/menu?lang=en`, { headers: { 'if-none-match': etag! } });
    expect(res.status).toBe(200);
    const menu = expectSchema(PublicMenuSchema, await res.json());
    expect(menu.items.find((i) => i.id === kheer.id)).toBeUndefined();
  });

  it('setting show_unavailable_items shows it greyed out instead', async () => {
    const owner = await fx.token('owner');
    expectOk(await put('/admin/settings', { show_unavailable_items: true }, { token: owner }));
    const menu = expectSchema(PublicMenuSchema, (await get('/public/menu')).body);
    expect(menu.items.find((i) => i.name_en === 'Kheer')!.available).toBe(false);
    expectOk(await put('/admin/settings', { show_unavailable_items: false }, { token: owner }));
  });

  it('inactive categories and unavailable add-ons are hidden', async () => {
    const manager = await fx.token('manager');
    const drinks = fx.data.categories.find((c) => c.name_en === 'Drinks')!;
    expectOk(await patch(`/admin/categories/${drinks.id}`, { active: false }, { token: manager }));
    const pizza = fx.item('Chicken Fajita Pizza');
    expectOk(await patch(`/admin/addons/${pizza.addon_ids[1]}`, { available: false }, { token: manager }));
    const menu = expectSchema(PublicMenuSchema, (await get('/public/menu')).body);
    expect(menu.categories.map((c) => c.name_en)).not.toContain('Drinks');
    expect(menu.items.some((i) => i.category_id === drinks.id)).toBe(false);
    expect(menu.items.find((i) => i.id === pizza.id)!.addons.map((a) => a.name_en)).toEqual(['Extra Cheese']);
  });
});
