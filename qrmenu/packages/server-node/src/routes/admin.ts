/** Admin endpoints: menu CRUD + photos, tables + QR cards, staff, settings, system info. */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyRequest } from 'fastify';
import { menuUrl, randomToken, ulid, wifiQrString, type Lang, type Role } from '@qrmenu/shared';
import { hashPin } from '../auth.js';
import type { Ctx } from '../context.js';
import { int } from '../db.js';
import { emitMenu, emitTable } from '../emit.js';
import { ApiError, notFound } from '../errors.js';
import { processItemImage, processLogo } from '../images.js';
import { activateLicense, adminLicense, assertTablesAllowed, licenseStatus, touchLicense } from '../license.js';
import { baseUrlFor, lanAddresses } from '../netinfo.js';
import { qrSvg } from '../qr.js';
import { getCategoryRow, getItem, getItemRow, listCategories, listItems, toAddon, toCategory, toVariant, type AddonRow, type VariantRow } from '../repo/menu.js';
import { activeOwnerCount, audit, getUserRow, ROLE_ORDER, toDevice, toUser, type DeviceRow, type UserRow } from '../repo/misc.js';
import { bumpMenuVersion, getSettingsRow, toSettings, updateSettings } from '../repo/settings.js';
import { getTableRow, listAdminTables, toAdminTable, type TableRow } from '../repo/tables.js';
import { requireStaff, type HandlerMap } from './types.js';

/** Base URL printed in the QR codes: settings.server_url, else the address the admin used, else the first LAN IP. */
export function resolveServerUrl(ctx: Ctx, req: FastifyRequest): string {
  const configured = getSettingsRow(ctx.db).server_url;
  if (configured) return configured.replace(/\/+$/, '');
  const host = req.headers.host ?? '';
  if (host && !/^(localhost|127\.|\[::1\]|::1)/i.test(host)) return `http://${host}`;
  const ip = lanAddresses()[0] ?? 'localhost';
  return baseUrlFor(ip, ctx.port);
}

function menuChanged(ctx: Ctx): void {
  bumpMenuVersion(ctx.db);
}

/** Build a dynamic UPDATE from a validated patch (keys come only from strict zod schemas). */
function patchRow(ctx: Ctx, table: string, id: string, patch: Record<string, unknown>, map: Record<string, (v: unknown) => [string, unknown]> = {}): void {
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    const [col, val] = map[k] ? map[k](v) : [k, typeof v === 'boolean' ? int(v) : v];
    sets.push(`${col} = ?`);
    vals.push(val);
  }
  if (table === 'items' || table === 'categories') {
    sets.push('updated_at = ?');
    vals.push(ctx.clock.now());
  }
  if (sets.length === 0) return;
  ctx.db.prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
}

function uniqueLabel(ctx: Ctx, label: string, exceptId?: string): void {
  const clash = ctx.db
    .prepare('SELECT id FROM tables WHERE label = ? COLLATE NOCASE AND deleted_at IS NULL AND id IS NOT ?')
    .get(label, exceptId ?? null) as { id: string } | undefined;
  if (clash) throw new ApiError('CONFLICT', `Table "${label}" already exists`);
}

function lastOwnerGuard(ctx: Ctx, user: UserRow, next: { role?: string; active?: boolean; deleting?: boolean }): void {
  const losesOwner = user.role === 'owner' && user.active && (next.deleting || next.active === false || (next.role !== undefined && next.role !== 'owner'));
  if (losesOwner && activeOwnerCount(ctx.db) <= 1) throw new ApiError('CONFLICT', 'At least one active Owner is required');
}

export const adminHandlers: HandlerMap = {
  // ---------------- categories ----------------
  adminCategoriesList: ({ ctx }) => ({ categories: listCategories(ctx.db) }),

  adminCategoryCreate: (a) => {
    const { ctx, body } = a;
    const now = ctx.clock.now();
    if (body.printer_id && !ctx.db.prepare('SELECT 1 FROM printers WHERE id = ? AND deleted_at IS NULL').get(body.printer_id)) throw notFound('Printer');
    const id = ulid(now);
    const sort = body.sort ?? ((ctx.db.prepare('SELECT COALESCE(MAX(sort), 0) + 10 AS s FROM categories').get() as { s: number }).s);
    ctx.db
      .prepare('INSERT INTO categories (id, name_en, name_ur, sort, active, printer_id, station, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, body.name_en, body.name_ur ?? '', sort, int(body.active ?? true), body.printer_id ?? null, body.station ?? '', now, now);
    menuChanged(ctx);
    emitMenu(ctx, 'menu');
    return { category: toCategory(getCategoryRow(ctx.db, id)!) };
  },

  adminCategoryUpdate: (a) => {
    const { ctx, params, body } = a;
    if (!getCategoryRow(ctx.db, params.id)) throw notFound('Category');
    if (body.printer_id && !ctx.db.prepare('SELECT 1 FROM printers WHERE id = ? AND deleted_at IS NULL').get(body.printer_id)) throw notFound('Printer');
    patchRow(ctx, 'categories', params.id, body);
    menuChanged(ctx);
    emitMenu(ctx, 'menu');
    return { category: toCategory(getCategoryRow(ctx.db, params.id)!) };
  },

  adminCategoryDelete: (a) => {
    const { ctx, params } = a;
    const cat = getCategoryRow(ctx.db, params.id);
    if (!cat) throw notFound('Category');
    const n = (ctx.db.prepare('SELECT COUNT(*) n FROM items WHERE category_id = ?').get(cat.id) as { n: number }).n;
    if (n > 0) throw new ApiError('CONFLICT', `Category has ${n} item(s). Move or delete them first.`, { items: n });
    ctx.db.transaction(() => {
      ctx.db.prepare('DELETE FROM categories WHERE id = ?').run(cat.id);
      audit(ctx, requireStaff(a).id, 'category.delete', 'category', cat.id, { name: cat.name_en });
      menuChanged(ctx);
    })();
    emitMenu(ctx, 'menu');
    return { ok: true };
  },

  // ---------------- items ----------------
  adminItemsList: ({ ctx }) => ({ items: listItems(ctx.db) }),

  adminItemGet: ({ ctx, params }) => {
    const item = getItem(ctx.db, params.id);
    if (!item) throw notFound('Item');
    return { item };
  },

  adminItemCreate: (a) => {
    const { ctx, body } = a;
    if (!getCategoryRow(ctx.db, body.category_id)) throw notFound('Category');
    const now = ctx.clock.now();
    const id = ulid(now);
    const sort = body.sort ?? ((ctx.db.prepare('SELECT COALESCE(MAX(sort), 0) + 10 AS s FROM items WHERE category_id = ?').get(body.category_id) as { s: number }).s);
    ctx.db
      .prepare(
        `INSERT INTO items (id, category_id, name_en, name_ur, desc_en, desc_ur, base_price, tags_json, available, sort, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, body.category_id, body.name_en, body.name_ur ?? '', body.desc_en ?? '', body.desc_ur ?? '', body.base_price, JSON.stringify(body.tags ?? []), int(body.available ?? true), sort, now, now);
    menuChanged(ctx);
    emitMenu(ctx, 'menu');
    return { item: getItem(ctx.db, id)! };
  },

  adminItemUpdate: (a) => {
    const { ctx, params, body } = a;
    const staff = requireStaff(a);
    const before = getItemRow(ctx.db, params.id);
    if (!before) throw notFound('Item');
    if (body.category_id && !getCategoryRow(ctx.db, body.category_id)) throw notFound('Category');
    ctx.db.transaction(() => {
      patchRow(ctx, 'items', params.id, body, { tags: (v) => ['tags_json', JSON.stringify(v)] });
      if (body.base_price !== undefined && body.base_price !== before.base_price) {
        audit(ctx, staff.id, 'item.price_change', 'item', before.id, { name: before.name_en, from: before.base_price, to: body.base_price });
      }
      menuChanged(ctx);
    })();
    emitMenu(ctx, body.available !== undefined ? 'availability' : 'menu', { item_id: params.id });
    return { item: getItem(ctx.db, params.id)! };
  },

  adminItemDelete: (a) => {
    const { ctx, params } = a;
    const item = getItemRow(ctx.db, params.id);
    if (!item) throw notFound('Item');
    ctx.db.transaction(() => {
      ctx.db.prepare('DELETE FROM items WHERE id = ?').run(item.id);
      audit(ctx, requireStaff(a).id, 'item.delete', 'item', item.id, { name: item.name_en, price: item.base_price });
      menuChanged(ctx);
    })();
    if (item.image_path) rmSync(join(ctx.uploadsDir, item.image_path), { force: true });
    emitMenu(ctx, 'menu');
    return { ok: true };
  },

  adminItemImage: async (a) => {
    const { ctx, params, body } = a;
    const item = getItemRow(ctx.db, params.id);
    if (!item) throw notFound('Item');
    const img = await processItemImage(body as Buffer);
    const dir = join(ctx.uploadsDir, 'items');
    mkdirSync(dir, { recursive: true });
    const file = `items/${item.id}-${Date.now().toString(36)}.${img.ext}`;
    writeFileSync(join(ctx.uploadsDir, file), img.data);
    ctx.db.prepare('UPDATE items SET image_path = ?, updated_at = ? WHERE id = ?').run(file, ctx.clock.now(), item.id);
    if (item.image_path) rmSync(join(ctx.uploadsDir, item.image_path), { force: true });
    menuChanged(ctx);
    emitMenu(ctx, 'menu', { item_id: item.id });
    return { image_url: getItem(ctx.db, item.id)!.image_url!, bytes: img.data.length, width: img.width, height: img.height };
  },

  adminItemImageDelete: (a) => {
    const { ctx, params } = a;
    const item = getItemRow(ctx.db, params.id);
    if (!item) throw notFound('Item');
    if (item.image_path) {
      ctx.db.prepare('UPDATE items SET image_path = NULL, updated_at = ? WHERE id = ?').run(ctx.clock.now(), item.id);
      rmSync(join(ctx.uploadsDir, item.image_path), { force: true });
      menuChanged(ctx);
      emitMenu(ctx, 'menu', { item_id: item.id });
    }
    return { ok: true };
  },

  // ---------------- variants ----------------
  adminVariantCreate: ({ ctx, body }) => {
    if (!getItemRow(ctx.db, body.item_id)) throw notFound('Item');
    const id = ulid(ctx.clock.now());
    const sort = body.sort ?? ((ctx.db.prepare('SELECT COUNT(*) n FROM item_variants WHERE item_id = ?').get(body.item_id) as { n: number }).n);
    ctx.db.prepare('INSERT INTO item_variants (id, item_id, name_en, name_ur, price, sort) VALUES (?, ?, ?, ?, ?, ?)').run(id, body.item_id, body.name_en, body.name_ur ?? '', body.price, sort);
    ctx.db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run(ctx.clock.now(), body.item_id);
    menuChanged(ctx);
    emitMenu(ctx, 'menu', { item_id: body.item_id });
    return { variant: toVariant(ctx.db.prepare('SELECT * FROM item_variants WHERE id = ?').get(id) as VariantRow) };
  },

  adminVariantUpdate: (a) => {
    const { ctx, params, body } = a;
    const before = ctx.db.prepare('SELECT * FROM item_variants WHERE id = ?').get(params.id) as VariantRow | undefined;
    if (!before) throw notFound('Variant');
    ctx.db.transaction(() => {
      patchRow(ctx, 'item_variants', params.id, body);
      if (body.price !== undefined && body.price !== before.price) {
        audit(ctx, requireStaff(a).id, 'variant.price_change', 'variant', before.id, { item_id: before.item_id, name: before.name_en, from: before.price, to: body.price });
      }
      ctx.db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run(ctx.clock.now(), before.item_id);
      menuChanged(ctx);
    })();
    emitMenu(ctx, 'menu', { item_id: before.item_id });
    return { variant: toVariant(ctx.db.prepare('SELECT * FROM item_variants WHERE id = ?').get(params.id) as VariantRow) };
  },

  adminVariantDelete: (a) => {
    const { ctx, params } = a;
    const v = ctx.db.prepare('SELECT * FROM item_variants WHERE id = ?').get(params.id) as VariantRow | undefined;
    if (!v) throw notFound('Variant');
    ctx.db.prepare('DELETE FROM item_variants WHERE id = ?').run(v.id);
    audit(ctx, requireStaff(a).id, 'variant.delete', 'variant', v.id, { item_id: v.item_id, name: v.name_en });
    menuChanged(ctx);
    emitMenu(ctx, 'menu', { item_id: v.item_id });
    return { ok: true };
  },

  // ---------------- add-ons ----------------
  adminAddonCreate: ({ ctx, body }) => {
    if (!getItemRow(ctx.db, body.item_id)) throw notFound('Item');
    const id = ulid(ctx.clock.now());
    ctx.db
      .prepare('INSERT INTO item_addons (id, item_id, name_en, name_ur, price, max_qty, available) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, body.item_id, body.name_en, body.name_ur ?? '', body.price, body.max_qty ?? 1, int(body.available ?? true));
    ctx.db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run(ctx.clock.now(), body.item_id);
    menuChanged(ctx);
    emitMenu(ctx, 'menu', { item_id: body.item_id });
    return { addon: toAddon(ctx.db.prepare('SELECT * FROM item_addons WHERE id = ?').get(id) as AddonRow) };
  },

  adminAddonUpdate: (a) => {
    const { ctx, params, body } = a;
    const before = ctx.db.prepare('SELECT * FROM item_addons WHERE id = ?').get(params.id) as AddonRow | undefined;
    if (!before) throw notFound('Add-on');
    ctx.db.transaction(() => {
      patchRow(ctx, 'item_addons', params.id, body);
      if (body.price !== undefined && body.price !== before.price) {
        audit(ctx, requireStaff(a).id, 'addon.price_change', 'addon', before.id, { item_id: before.item_id, name: before.name_en, from: before.price, to: body.price });
      }
      ctx.db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run(ctx.clock.now(), before.item_id);
      menuChanged(ctx);
    })();
    emitMenu(ctx, body.available !== undefined ? 'availability' : 'menu', { item_id: before.item_id });
    return { addon: toAddon(ctx.db.prepare('SELECT * FROM item_addons WHERE id = ?').get(params.id) as AddonRow) };
  },

  adminAddonDelete: (a) => {
    const { ctx, params } = a;
    const ad = ctx.db.prepare('SELECT * FROM item_addons WHERE id = ?').get(params.id) as AddonRow | undefined;
    if (!ad) throw notFound('Add-on');
    ctx.db.prepare('DELETE FROM item_addons WHERE id = ?').run(ad.id);
    audit(ctx, requireStaff(a).id, 'addon.delete', 'addon', ad.id, { item_id: ad.item_id, name: ad.name_en });
    menuChanged(ctx);
    emitMenu(ctx, 'menu', { item_id: ad.item_id });
    return { ok: true };
  },

  // ---------------- tables & QR cards ----------------
  adminTablesList: ({ ctx, req }) => ({ tables: listAdminTables(ctx.db, resolveServerUrl(ctx, req)) }),

  adminTableCreate: ({ ctx, req, body }) => {
    uniqueLabel(ctx, body.label);
    assertTablesAllowed(ctx, 1);
    const now = ctx.clock.now();
    const id = ulid(now);
    const sort = body.sort ?? ((ctx.db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM tables WHERE deleted_at IS NULL').get() as { s: number }).s);
    ctx.db
      .prepare('INSERT INTO tables (id, label, area, seats, qr_token, status, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, body.label, body.area ?? '', body.seats ?? 4, randomToken(16), 'free', sort, now);
    emitTable(ctx, id);
    return { table: toAdminTable(ctx.db, getTableRow(ctx.db, id)!, resolveServerUrl(ctx, req)) };
  },

  adminTableUpdate: ({ ctx, req, params, body }) => {
    if (!getTableRow(ctx.db, params.id)) throw notFound('Table');
    if (body.label !== undefined) uniqueLabel(ctx, body.label, params.id);
    patchRow(ctx, 'tables', params.id, body);
    emitTable(ctx, params.id);
    return { table: toAdminTable(ctx.db, getTableRow(ctx.db, params.id)!, resolveServerUrl(ctx, req)) };
  },

  adminTableDelete: (a) => {
    const { ctx, params } = a;
    const t = getTableRow(ctx.db, params.id);
    if (!t) throw notFound('Table');
    if (t.current_session_id) throw new ApiError('CONFLICT', 'Table has an open session. Close it first.');
    ctx.db.prepare('UPDATE tables SET deleted_at = ? WHERE id = ?').run(ctx.clock.now(), t.id);
    audit(ctx, requireStaff(a).id, 'table.delete', 'table', t.id, { label: t.label });
    return { ok: true };
  },

  adminTableRegenerateToken: (a) => {
    const { ctx, req, params } = a;
    const t = getTableRow(ctx.db, params.id);
    if (!t) throw notFound('Table');
    ctx.db.prepare('UPDATE tables SET qr_token = ? WHERE id = ?').run(randomToken(16), t.id);
    audit(ctx, requireStaff(a).id, 'table.regenerate_qr', 'table', t.id, { label: t.label });
    return { table: toAdminTable(ctx.db, getTableRow(ctx.db, t.id)!, resolveServerUrl(ctx, req)) };
  },

  adminQrCards: async ({ ctx, req }) => {
    const s = toSettings(getSettingsRow(ctx.db));
    const base = resolveServerUrl(ctx, req);
    const wifi = wifiQrString(s.wifi_ssid, s.wifi_password, s.wifi_type);
    const wifiSvg = wifi ? await qrSvg(wifi) : null;
    const rows = (ctx.db.prepare('SELECT * FROM tables WHERE deleted_at IS NULL').all() as TableRow[]).sort(
      (x, y) => x.sort - y.sort || x.label.localeCompare(y.label, undefined, { numeric: true }),
    );
    const cards = [];
    for (const t of rows) {
      const url = menuUrl(base, t.label, t.qr_token);
      cards.push({ table_id: t.id, label: t.label, area: t.area, menu_url: url, menu_qr_svg: await qrSvg(url), wifi_string: wifi, wifi_qr_svg: wifiSvg });
    }
    return { restaurant_name: s.restaurant_name, restaurant_name_ur: s.restaurant_name_ur, wifi_ssid: s.wifi_ssid, server_url: base, cards };
  },

  // ---------------- users ----------------
  adminUsersList: ({ ctx }) => {
    const rows = ctx.db.prepare('SELECT * FROM users WHERE deleted_at IS NULL').all() as UserRow[];
    rows.sort((x, y) => ROLE_ORDER[x.role] - ROLE_ORDER[y.role] || x.name.localeCompare(y.name));
    return { users: rows.map((r) => toUser(r, ctx.clock.now())) };
  },

  adminUserCreate: (a) => {
    const { ctx, body } = a;
    const now = ctx.clock.now();
    const id = ulid(now);
    ctx.db
      .prepare('INSERT INTO users (id, name, role, pin_hash, active, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, body.name, body.role, hashPin(body.pin), int(body.active ?? true), now);
    audit(ctx, requireStaff(a).id, 'user.create', 'user', id, { name: body.name, role: body.role });
    return { user: toUser(getUserRow(ctx.db, id)!, now) };
  },

  adminUserUpdate: (a) => {
    const { ctx, params, body } = a;
    const user = getUserRow(ctx.db, params.id);
    if (!user) throw notFound('User');
    lastOwnerGuard(ctx, user, { role: body.role, active: body.active });
    const sets: string[] = [];
    const vals: unknown[] = [];
    let bumpTokens = false;
    if (body.name !== undefined) (sets.push('name = ?'), vals.push(body.name));
    if (body.role !== undefined && body.role !== user.role) (sets.push('role = ?'), vals.push(body.role), (bumpTokens = true));
    if (body.active !== undefined) {
      sets.push('active = ?');
      vals.push(int(body.active));
      if (!body.active) bumpTokens = true;
    }
    if (body.pin !== undefined) {
      sets.push('pin_hash = ?', 'pin_is_default = 0', 'failed_attempts = 0', 'locked_until = NULL');
      vals.push(hashPin(body.pin));
      bumpTokens = true;
    }
    if (bumpTokens) sets.push('token_version = token_version + 1');
    if (sets.length) ctx.db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...vals, user.id);
    audit(ctx, requireStaff(a).id, 'user.update', 'user', user.id, { fields: Object.keys(body).filter((k) => k !== 'pin'), pin_changed: body.pin !== undefined });
    return { user: toUser(getUserRow(ctx.db, user.id)!, ctx.clock.now()) };
  },

  adminUserDelete: (a) => {
    const { ctx, params } = a;
    const staff = requireStaff(a);
    const user = getUserRow(ctx.db, params.id);
    if (!user) throw notFound('User');
    if (user.id === staff.id) throw new ApiError('CONFLICT', 'You cannot remove yourself');
    lastOwnerGuard(ctx, user, { deleting: true });
    ctx.db.prepare('UPDATE users SET deleted_at = ?, active = 0, token_version = token_version + 1 WHERE id = ?').run(ctx.clock.now(), user.id);
    audit(ctx, staff.id, 'user.delete', 'user', user.id, { name: user.name, role: user.role });
    return { ok: true };
  },

  // ---------------- settings ----------------
  adminSettingsGet: ({ ctx }) => ({ settings: toSettings(getSettingsRow(ctx.db)) }),

  adminSettingsUpdate: (a) => {
    const { ctx, body } = a;
    const current = toSettings(getSettingsRow(ctx.db));
    const languages: Lang[] = body.languages ?? current.languages;
    const defaultLang: Lang = body.default_lang ?? current.default_lang;
    if (!languages.includes(defaultLang)) throw new ApiError('VALIDATION_ERROR', 'Default language must be one of the menu languages', { field: 'default_lang' });
    const row = ctx.db.transaction(() => {
      const r = updateSettings(ctx, body);
      const changed = Object.keys(body);
      const money = ['tax_rate_bp', 'tax_inclusive', 'tax_on_service_charge', 'service_charge_bp', 'rounding', 'discount_limits'].filter((k) => k in body);
      audit(ctx, requireStaff(a).id, 'settings.update', 'settings', null, {
        fields: changed,
        ...(money.length ? { before: Object.fromEntries(money.map((k) => [k, current[k as keyof typeof current]])), after: Object.fromEntries(money.map((k) => [k, body[k]])) } : {}),
      });
      return r;
    })();
    emitMenu(ctx, 'settings');
    return { settings: toSettings(row) };
  },

  adminLogo: async ({ ctx, body }) => {
    const img = await processLogo(body as Buffer);
    mkdirSync(ctx.uploadsDir, { recursive: true });
    const old = getSettingsRow(ctx.db).logo_path;
    const file = `logo-${Date.now().toString(36)}.${img.ext}`;
    writeFileSync(join(ctx.uploadsDir, file), img.data);
    ctx.db.prepare('UPDATE settings SET logo_path = ?, updated_at = ?, menu_version = menu_version + 1 WHERE id = 1').run(file, ctx.clock.now());
    if (old) rmSync(join(ctx.uploadsDir, old), { force: true });
    emitMenu(ctx, 'settings');
    return { image_url: toSettings(getSettingsRow(ctx.db)).logo_url!, bytes: img.data.length, width: img.width, height: img.height };
  },

  // ---------------- system ----------------
  systemInfo: ({ ctx, req }) => {
    const online = ctx.hub.onlineDeviceIds();
    const devices = (ctx.db.prepare(`SELECT * FROM devices WHERE kind = 'staff' ORDER BY last_seen DESC LIMIT 100`).all() as DeviceRow[]).map((r) => toDevice(r, online));
    return {
      app: 'IronicXsoft QR Menu Server (Version B)',
      version: ctx.config.version,
      ip_addresses: lanAddresses(),
      port: ctx.port,
      server_url: resolveServerUrl(ctx, req),
      data_dir: ctx.config.dataDir,
      uptime_s: Math.floor((Date.now() - ctx.startedAt) / 1000),
      server_time: ctx.clock.now(),
      license: licenseStatus(ctx),
      devices,
      ws_clients: ctx.hub.clients.size,
      host: ctx.hostStatus,
    };
  },

  // ---------------- audit log (Phase 5) ----------------
  adminAudit: ({ ctx, query }) => {
    const q = query as { from?: string; to?: string; user_id?: string; action?: string; before?: string; limit?: number };
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.from) {
      where.push('a.at >= ?');
      args.push(localDayStart(q.from));
    }
    if (q.to) {
      where.push('a.at <= ?');
      args.push(localDayEnd(q.to));
    }
    if (q.user_id) {
      where.push('a.user_id = ?');
      args.push(q.user_id);
    }
    if (q.action) {
      if (q.action.endsWith('.')) {
        where.push('a.action LIKE ?');
        args.push(`${q.action}%`);
      } else {
        where.push('a.action = ?');
        args.push(q.action);
      }
    }
    if (q.before) {
      where.push('a.id < ?');
      args.push(q.before);
    }
    const limit = q.limit ?? 100;
    const rows = ctx.db
      .prepare(
        `SELECT a.*, u.name user_name, u.role user_role FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
          ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT ?`,
      )
      .all(...args, limit + 1) as {
      id: string;
      at: number;
      user_id: string | null;
      user_name: string | null;
      user_role: Role | null;
      action: string;
      entity: string;
      entity_id: string | null;
      details_json: string;
    }[];
    const page = rows.slice(0, limit);
    return {
      entries: page.map((r) => ({
        id: r.id,
        at: r.at,
        user_id: r.user_id,
        user_name: r.user_name,
        user_role: r.user_role,
        action: r.action,
        entity: r.entity,
        entity_id: r.entity_id,
        details: safeJson(r.details_json),
      })),
      next_before: rows.length > limit ? page[page.length - 1].id : null,
    };
  },

  // ---------------- license (Phase 5) ----------------
  licenseStatus: ({ ctx }) => {
    touchLicense(ctx);
    return licenseStatus(ctx);
  },

  adminLicense: ({ ctx }) => adminLicense(ctx),

  adminLicenseActivate: (a) => {
    const { ctx, body } = a;
    const staff = requireStaff(a);
    const p = activateLicense(ctx, body.key);
    audit(ctx, staff.id, 'license.activate', 'license', p.id, { edition: p.edition, tables: p.tables, expires: p.expires, customer: p.customer });
    return adminLicense(ctx);
  },
};

function safeJson(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : { value: v };
  } catch {
    return {};
  }
}

function localDayStart(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}
function localDayEnd(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d + 1).getTime() - 1;
}

