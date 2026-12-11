import type { Lang, RestaurantInfo, Settings, SettingsUpdate } from '@qrmenu/shared';
import type { Ctx } from '../context.js';
import { bool, int, type DB } from '../db.js';

export interface SettingsRow {
  restaurant_name: string;
  restaurant_name_ur: string;
  logo_path: string | null;
  address: string;
  phone: string;
  ntn: string;
  currency: string;
  tax_rate_bp: number;
  tax_inclusive: number;
  tax_on_service_charge: number;
  service_charge_bp: number;
  rounding: number;
  order_approval: string;
  languages: string;
  default_lang: string;
  show_unavailable_items: number;
  wifi_ssid: string;
  wifi_password: string;
  wifi_type: string;
  discount_limits_json: string;
  server_url: string;
  bill_footer: string;
  slip_lang: string;
  setup_done: number;
  backup_extra_dir: string;
  license_json: string;
  menu_version: number;
  updated_at: number;
}

export function getSettingsRow(db: DB): SettingsRow {
  return db.prepare('SELECT * FROM settings WHERE id = 1').get() as SettingsRow;
}

export function uploadUrl(path: string | null, version: number | string): string | null {
  return path ? `/uploads/${path}?v=${version}` : null;
}

export function toSettings(row: SettingsRow): Settings {
  return {
    restaurant_name: row.restaurant_name,
    restaurant_name_ur: row.restaurant_name_ur,
    logo_url: uploadUrl(row.logo_path, row.updated_at),
    address: row.address,
    phone: row.phone,
    ntn: row.ntn,
    currency: row.currency,
    tax_rate_bp: row.tax_rate_bp,
    tax_inclusive: bool(row.tax_inclusive),
    tax_on_service_charge: bool(row.tax_on_service_charge),
    service_charge_bp: row.service_charge_bp,
    rounding: row.rounding as Settings['rounding'],
    order_approval: row.order_approval as Settings['order_approval'],
    languages: JSON.parse(row.languages) as Lang[],
    default_lang: row.default_lang as Lang,
    show_unavailable_items: bool(row.show_unavailable_items),
    wifi_ssid: row.wifi_ssid,
    wifi_password: row.wifi_password,
    wifi_type: row.wifi_type as Settings['wifi_type'],
    discount_limits: JSON.parse(row.discount_limits_json) as Settings['discount_limits'],
    server_url: row.server_url,
    bill_footer: row.bill_footer,
    slip_lang: row.slip_lang as Settings['slip_lang'],
    updated_at: row.updated_at,
  };
}

export function restaurantInfo(row: SettingsRow): RestaurantInfo {
  const s = toSettings(row);
  return {
    name: s.restaurant_name,
    name_ur: s.restaurant_name_ur,
    logo_url: s.logo_url,
    address: s.address,
    phone: s.phone,
    currency: s.currency,
    languages: s.languages,
    default_lang: s.default_lang,
    tax_inclusive: s.tax_inclusive,
    tax_rate_bp: s.tax_rate_bp,
    service_charge_bp: s.service_charge_bp,
  };
}

const BOOL_FIELDS = new Set(['tax_inclusive', 'tax_on_service_charge', 'show_unavailable_items']);

export function updateSettings(ctx: Ctx, patch: SettingsUpdate): SettingsRow {
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (key === 'languages') {
      sets.push('languages = ?');
      values.push(JSON.stringify(value));
    } else if (key === 'discount_limits') {
      sets.push('discount_limits_json = ?');
      values.push(JSON.stringify(value));
    } else if (BOOL_FIELDS.has(key)) {
      sets.push(`${key} = ?`);
      values.push(int(value as boolean));
    } else {
      sets.push(`${key} = ?`);
      values.push(value);
    }
  }
  sets.push('updated_at = ?', 'menu_version = menu_version + 1');
  values.push(ctx.clock.now());
  ctx.db.prepare(`UPDATE settings SET ${sets.join(', ')} WHERE id = 1`).run(...values);
  return getSettingsRow(ctx.db);
}

/** Bump the menu version (ETag) after any menu change. */
export function bumpMenuVersion(db: DB): number {
  db.prepare('UPDATE settings SET menu_version = menu_version + 1 WHERE id = 1').run();
  return (db.prepare('SELECT menu_version FROM settings WHERE id = 1').get() as { menu_version: number }).menu_version;
}
