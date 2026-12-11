/**
 * First-run owner, demo data (for trying the system / screenshots) and the fixed
 * fixture used by tests/api-contract (POST /api/v1/__test__/reset).
 */
import { randomToken, ulid, type Role, type TestFixture } from '@qrmenu/shared';
import { hashPin } from './auth.js';
import type { Ctx } from './context.js';
import { DATA_TABLES } from './db.js';

export const DEFAULT_OWNER_PIN = '1234';

/** On first start: create the Owner so someone can log in (Phase 3 setup wizard will ask for the PIN). */
export function ensureOwner(ctx: Ctx, pin = process.env.QRMENU_OWNER_PIN ?? DEFAULT_OWNER_PIN): boolean {
  const n = (ctx.db.prepare('SELECT COUNT(*) n FROM users WHERE deleted_at IS NULL').get() as { n: number }).n;
  if (n > 0) return false;
  ctx.db
    .prepare('INSERT INTO users (id, name, role, pin_hash, active, created_at, pin_is_default) VALUES (?, ?, ?, ?, 1, ?, ?)')
    .run(ulid(ctx.clock.now()), 'Owner', 'owner', hashPin(pin), ctx.clock.now(), pin === DEFAULT_OWNER_PIN ? 1 : 0);
  return true;
}

export const DEMO_STAFF: { name: string; role: Role; pin: string }[] = [
  { name: 'Owner', role: 'owner', pin: '1234' },
  { name: 'Ahmed (Manager)', role: 'manager', pin: '2222' },
  { name: 'Sana (Cashier)', role: 'cashier', pin: '3333' },
  { name: 'Bilal (Waiter)', role: 'waiter', pin: '4444' },
  { name: 'Kitchen', role: 'kitchen', pin: '5555' },
];

interface DemoItem {
  en: string;
  ur: string;
  desc_en?: string;
  desc_ur?: string;
  price: number;
  tags?: string[];
  variants?: [string, string, number][];
  addons?: [string, string, number, number][];
}

const DEMO_MENU: { en: string; ur: string; items: DemoItem[] }[] = [
  {
    en: 'BBQ',
    ur: 'باربی کیو',
    items: [
      { en: 'Chicken Tikka', ur: 'چکن تکہ', desc_en: 'Charcoal grilled leg piece with mint chutney', desc_ur: 'کوئلے پر بنا لیگ پیس، پودینے کی چٹنی کے ساتھ', price: 65000, tags: ['popular'] },
      { en: 'Seekh Kabab (4 pcs)', ur: 'سیخ کباب (4 عدد)', desc_en: 'Beef mince kababs, onion salad', desc_ur: 'بیف قیمہ کباب، پیاز کا سلاد', price: 55000, tags: ['spicy', 'popular'] },
      { en: 'Malai Boti', ur: 'ملائی بوٹی', desc_en: 'Creamy boneless chicken cubes', desc_ur: 'کریمی بون لیس چکن', price: 75000, tags: ['new'] },
    ],
  },
  {
    en: 'Karahi',
    ur: 'کڑاہی',
    items: [
      { en: 'Chicken Karahi', ur: 'چکن کڑاہی', desc_en: 'Tomato, green chilli, ginger. Served with naan', desc_ur: 'ٹماٹر، ہری مرچ، ادرک۔ نان کے ساتھ', price: 140000, tags: ['spicy'], variants: [['Half', 'ہاف', 140000], ['Full', 'فل', 260000]] },
      { en: 'Mutton Karahi', ur: 'مٹن کڑاہی', desc_en: 'Slow cooked mutton in desi ghee', desc_ur: 'دیسی گھی میں پکا مٹن', price: 240000, tags: ['popular'], variants: [['Half', 'ہاف', 240000], ['Full', 'فل', 460000]] },
    ],
  },
  {
    en: 'Burgers',
    ur: 'برگر',
    items: [
      { en: 'Zinger Burger', ur: 'زنگر برگر', desc_en: 'Crispy fried chicken fillet, lettuce, mayo', desc_ur: 'کرسپی چکن فلے، سلاد، میونیز', price: 55000, tags: ['popular'], addons: [['Extra Cheese', 'اضافی پنیر', 10000, 2], ['Jalapenos', 'ہلاپینو', 6000, 1]] },
      { en: 'Beef Smash Burger', ur: 'بیف اسمیش برگر', desc_en: 'Double smashed patty, cheddar, pickles', desc_ur: 'ڈبل پیٹی، چیڈر، اچار', price: 85000, tags: ['new'], addons: [['Extra Cheese', 'اضافی پنیر', 10000, 2]] },
    ],
  },
  {
    en: 'Pizza',
    ur: 'پیزا',
    items: [
      {
        en: 'Chicken Fajita Pizza',
        ur: 'چکن فاہیتا پیزا',
        desc_en: 'Fajita chicken, capsicum, onion, mozzarella',
        desc_ur: 'فاہیتا چکن، شملہ مرچ، پیاز، موزریلا',
        price: 75000,
        tags: ['popular'],
        variants: [['Small', 'چھوٹا', 75000], ['Medium', 'درمیانہ', 135000], ['Large', 'بڑا', 185000]],
        addons: [['Extra Cheese', 'اضافی پنیر', 15000, 2], ['Olives', 'زیتون', 8000, 1]],
      },
    ],
  },
  {
    en: 'Drinks',
    ur: 'مشروبات',
    items: [
      { en: 'Mint Margarita', ur: 'منٹ مارگریٹا', desc_en: 'Fresh mint, lemon, crushed ice', desc_ur: 'تازہ پودینہ، لیموں، برف', price: 35000 },
      { en: 'Soft Drink', ur: 'سافٹ ڈرنک', price: 12000, variants: [['Regular', 'ریگولر', 12000], ['1.5 Litre', 'ڈیڑھ لیٹر', 30000]] },
      { en: 'Doodh Patti Chai', ur: 'دودھ پتی چائے', desc_en: 'Strong milk tea', desc_ur: 'کڑک دودھ پتی', price: 12000, tags: ['popular'] },
    ],
  },
  {
    en: 'Desserts',
    ur: 'میٹھا',
    items: [
      { en: 'Kheer', ur: 'کھیر', desc_en: 'Rice pudding with pistachio', desc_ur: 'پستے والی کھیر', price: 25000 },
      { en: 'Gulab Jamun (2 pcs)', ur: 'گلاب جامن (2 عدد)', price: 20000 },
    ],
  },
];

/** Delete every row of every data table and reset settings (tests + "factory reset"). */
export function wipeData(ctx: Ctx): void {
  const run = ctx.db.transaction(() => {
    ctx.db.pragma('defer_foreign_keys = ON');
    for (const t of DATA_TABLES) ctx.db.prepare(`DELETE FROM ${t}`).run();
    ctx.db.prepare('DELETE FROM settings').run();
    ctx.db.prepare('INSERT INTO settings (id, updated_at) VALUES (1, ?)').run(ctx.clock.now());
  });
  run();
}

/** Load demo staff, settings, menu and tables. Returns the fixture with ids (and plain PINs for tests). */
export function seedDemo(ctx: Ctx, opts: { tables?: number } = {}): TestFixture {
  const now = ctx.clock.now();
  const fixture: TestFixture = { users: [], tables: [], categories: [], items: [] };
  const run = ctx.db.transaction(() => {
    ctx.db
      .prepare(
        `UPDATE settings SET restaurant_name = ?, restaurant_name_ur = ?, address = ?, phone = ?, currency = 'Rs',
           tax_rate_bp = 1600, service_charge_bp = 0, rounding = 100, wifi_ssid = ?, wifi_password = ?, wifi_type = 'WPA', setup_done = 1,
           updated_at = ? WHERE id = 1`,
      )
      .run('City Cafe & Grill', 'سٹی کیفے اینڈ گرل', 'Main Boulevard, Lahore', '0300-1234567', 'CityCafe-Guest', 'chai1234', now);

    const userIns = ctx.db.prepare('INSERT INTO users (id, name, role, pin_hash, active, created_at) VALUES (?, ?, ?, ?, 1, ?)');
    for (const s of DEMO_STAFF) {
      const id = ulid(ctx.clock.now());
      userIns.run(id, s.name, s.role, hashPin(s.pin), now);
      fixture.users.push({ id, name: s.name, role: s.role, pin: s.pin });
    }

    seedMenu(ctx, fixture);

    const tableIns = ctx.db.prepare('INSERT INTO tables (id, label, area, seats, qr_token, status, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const count = opts.tables ?? 8;
    for (let i = 1; i <= count; i++) {
      const id = ulid(ctx.clock.now());
      const token = randomToken(16);
      tableIns.run(id, String(i), i <= 6 ? 'Hall' : 'Family', i <= 6 ? 4 : 6, token, 'free', i, now);
      fixture.tables.push({ id, label: String(i), qr_token: token });
    }
    ctx.db.prepare('UPDATE settings SET menu_version = menu_version + 1').run();
  });
  run();
  return fixture;
}

/** The demo menu (6 categories, 13 items). Also offered as a "sample menu" by the setup wizard. */
export function seedMenu(ctx: Ctx, fixture: Pick<TestFixture, 'categories' | 'items'> = { categories: [], items: [] }): Pick<TestFixture, 'categories' | 'items'> {
  const now = ctx.clock.now();
  const catIns = ctx.db.prepare('INSERT INTO categories (id, name_en, name_ur, sort, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)');
  const itemIns = ctx.db.prepare(
    `INSERT INTO items (id, category_id, name_en, name_ur, desc_en, desc_ur, base_price, tags_json, available, sort, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
  );
  const varIns = ctx.db.prepare('INSERT INTO item_variants (id, item_id, name_en, name_ur, price, sort) VALUES (?, ?, ?, ?, ?, ?)');
  const addIns = ctx.db.prepare('INSERT INTO item_addons (id, item_id, name_en, name_ur, price, max_qty, available) VALUES (?, ?, ?, ?, ?, ?, 1)');
  DEMO_MENU.forEach((cat, ci) => {
    const catId = ulid(ctx.clock.now());
    catIns.run(catId, cat.en, cat.ur, (ci + 1) * 10, now, now);
    fixture.categories.push({ id: catId, name_en: cat.en });
    cat.items.forEach((it, ii) => {
      const itemId = ulid(ctx.clock.now());
      itemIns.run(itemId, catId, it.en, it.ur, it.desc_en ?? '', it.desc_ur ?? '', it.price, JSON.stringify(it.tags ?? []), (ii + 1) * 10, now, now);
      const variant_ids: string[] = [];
      const addon_ids: string[] = [];
      (it.variants ?? []).forEach(([en, ur, price], vi) => {
        const id = ulid(ctx.clock.now());
        varIns.run(id, itemId, en, ur, price, vi);
        variant_ids.push(id);
      });
      for (const [en, ur, price, max] of it.addons ?? []) {
        const id = ulid(ctx.clock.now());
        addIns.run(id, itemId, en, ur, price, max);
        addon_ids.push(id);
      }
      fixture.items.push({ id: itemId, name_en: it.en, category_id: catId, base_price: it.price, variant_ids, addon_ids });
    });
  });
  return fixture;
}
