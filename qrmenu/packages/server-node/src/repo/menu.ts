import { pickLang, type Addon, type Category, type Item, type Lang, type Variant } from '@qrmenu/shared';
import { bool, type DB } from '../db.js';
import { uploadUrl } from './settings.js';

export interface CategoryRow {
  id: string;
  name_en: string;
  name_ur: string;
  sort: number;
  active: number;
  printer_id: string | null;
  station: string;
  created_at: number;
  updated_at: number;
}

export interface ItemRow {
  id: string;
  category_id: string;
  name_en: string;
  name_ur: string;
  desc_en: string;
  desc_ur: string;
  base_price: number;
  image_path: string | null;
  tags_json: string;
  available: number;
  sort: number;
  created_at: number;
  updated_at: number;
}

export interface VariantRow {
  id: string;
  item_id: string;
  name_en: string;
  name_ur: string;
  price: number;
  sort: number;
}

export interface AddonRow {
  id: string;
  item_id: string;
  name_en: string;
  name_ur: string;
  price: number;
  max_qty: number;
  available: number;
}

export function toCategory(r: CategoryRow, lang: Lang = 'en'): Category {
  return {
    id: r.id,
    name_en: r.name_en,
    name_ur: r.name_ur,
    name: pickLang(r.name_en, r.name_ur, lang),
    sort: r.sort,
    active: bool(r.active),
    printer_id: r.printer_id,
    station: r.station,
  };
}

export function toVariant(r: VariantRow, lang: Lang = 'en'): Variant {
  return { id: r.id, item_id: r.item_id, name_en: r.name_en, name_ur: r.name_ur, name: pickLang(r.name_en, r.name_ur, lang), price: r.price, sort: r.sort };
}

export function toAddon(r: AddonRow, lang: Lang = 'en'): Addon {
  return {
    id: r.id,
    item_id: r.item_id,
    name_en: r.name_en,
    name_ur: r.name_ur,
    name: pickLang(r.name_en, r.name_ur, lang),
    price: r.price,
    max_qty: r.max_qty,
    available: bool(r.available),
  };
}

export function toItem(r: ItemRow, variants: VariantRow[], addons: AddonRow[], lang: Lang = 'en'): Item {
  return {
    id: r.id,
    category_id: r.category_id,
    name_en: r.name_en,
    name_ur: r.name_ur,
    name: pickLang(r.name_en, r.name_ur, lang),
    desc_en: r.desc_en,
    desc_ur: r.desc_ur,
    desc: pickLang(r.desc_en, r.desc_ur, lang),
    base_price: r.base_price,
    image_url: uploadUrl(r.image_path, r.updated_at),
    tags: JSON.parse(r.tags_json) as string[],
    available: bool(r.available),
    sort: r.sort,
    variants: variants.map((v) => toVariant(v, lang)),
    addons: addons.map((a) => toAddon(a, lang)),
    updated_at: r.updated_at,
  };
}

function groupBy<T extends { item_id: string }>(rows: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const list = m.get(r.item_id);
    if (list) list.push(r);
    else m.set(r.item_id, [r]);
  }
  return m;
}

export function listCategories(db: DB, opts: { activeOnly?: boolean; lang?: Lang } = {}): Category[] {
  const rows = db
    .prepare(`SELECT * FROM categories ${opts.activeOnly ? 'WHERE active = 1' : ''} ORDER BY sort, name_en`)
    .all() as CategoryRow[];
  return rows.map((r) => toCategory(r, opts.lang));
}

export interface ListItemsOptions {
  lang?: Lang;
  /** customer menu: only active categories, available add-ons */
  publicOnly?: boolean;
  /** customer menu: include out-of-stock items (shown greyed) */
  includeUnavailable?: boolean;
}

export function listItems(db: DB, opts: ListItemsOptions = {}): Item[] {
  const where: string[] = [];
  if (opts.publicOnly) {
    where.push('c.active = 1');
    if (!opts.includeUnavailable) where.push('i.available = 1');
  }
  const rows = db
    .prepare(
      `SELECT i.* FROM items i JOIN categories c ON c.id = i.category_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY c.sort, c.name_en, i.sort, i.name_en`,
    )
    .all() as ItemRow[];
  const variants = groupBy(db.prepare('SELECT * FROM item_variants ORDER BY sort, price').all() as VariantRow[]);
  const addons = groupBy(
    db.prepare(`SELECT * FROM item_addons ${opts.publicOnly ? 'WHERE available = 1' : ''} ORDER BY price, name_en`).all() as AddonRow[],
  );
  return rows.map((r) => toItem(r, variants.get(r.id) ?? [], addons.get(r.id) ?? [], opts.lang));
}

export function getItemRow(db: DB, id: string): ItemRow | undefined {
  return db.prepare('SELECT * FROM items WHERE id = ?').get(id) as ItemRow | undefined;
}

export function getItem(db: DB, id: string, lang: Lang = 'en'): Item | undefined {
  const r = getItemRow(db, id);
  if (!r) return undefined;
  const v = db.prepare('SELECT * FROM item_variants WHERE item_id = ? ORDER BY sort, price').all(id) as VariantRow[];
  const a = db.prepare('SELECT * FROM item_addons WHERE item_id = ? ORDER BY price, name_en').all(id) as AddonRow[];
  return toItem(r, v, a, lang);
}

export function getCategoryRow(db: DB, id: string): CategoryRow | undefined {
  return db.prepare('SELECT * FROM categories WHERE id = ?').get(id) as CategoryRow | undefined;
}
