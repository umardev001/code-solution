/** Phase 3: backup / restore (Owner) and the first-start setup wizard. */
import { LIMITS, permissionsOf, randomToken, ulid } from '@qrmenu/shared';
import { hashPin, signToken, type StaffTokenPayload } from '../auth.js';
import { backupsResponse, createBackup, readBackupFile, restoreBackup, setExtraFolder } from '../backup.js';
import type { Ctx } from '../context.js';
import { emitMenu, emitTable } from '../emit.js';
import { ApiError } from '../errors.js';
import { lanAddresses } from '../netinfo.js';
import { audit } from '../repo/misc.js';
import { getSettingsRow } from '../repo/settings.js';
import { ensureOwner, seedMenu } from '../seed.js';
import { requireStaff, type HandlerMap } from './types.js';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** The wizard runs only on the server device itself: localhost, or one of its own LAN addresses. */
export function isServerDevice(ip: string): boolean {
  if (LOOPBACK.has(ip)) return true;
  const plain = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  return lanAddresses().includes(plain);
}

export const setupDone = (ctx: Ctx): boolean => getSettingsRow(ctx.db).setup_done === 1;

function sendFile(reply: { header(k: string, v: string): unknown; type(t: string): unknown }, name: string): void {
  reply.header('content-disposition', `attachment; filename="${name}"`);
  reply.header('cache-control', 'no-store');
  reply.type('application/octet-stream');
}

export const systemHandlers: HandlerMap = {
  // ---------------- backup / restore ----------------
  adminBackupDownload: (a) => {
    const { ctx, reply } = a;
    const staff = requireStaff(a);
    const b = createBackup(ctx, 'manual');
    audit(ctx, staff.id, 'backup.create', 'backup', b.name, { size: b.size, download: true });
    sendFile(reply, b.name);
    return readBackupFile(ctx, b.name);
  },

  adminBackupsList: ({ ctx }) => backupsResponse(ctx),

  adminBackupCreate: (a) => {
    const staff = requireStaff(a);
    const backup = createBackup(a.ctx, 'manual');
    audit(a.ctx, staff.id, 'backup.create', 'backup', backup.name, { size: backup.size });
    return { backup };
  },

  adminBackupFolder: (a) => {
    const staff = requireStaff(a);
    setExtraFolder(a.ctx, a.body.extra_folder);
    audit(a.ctx, staff.id, 'backup.folder', 'settings', '1', { extra_folder: a.body.extra_folder });
    return backupsResponse(a.ctx);
  },

  adminBackupGet: ({ ctx, params, reply }) => {
    const bytes = readBackupFile(ctx, params.name);
    sendFile(reply, params.name);
    return bytes;
  },

  adminRestore: async (a) => {
    const staff = requireStaff(a);
    const bytes = a.body as Buffer;
    if (!bytes.length) throw new ApiError('BACKUP_INVALID', 'The backup file is empty');
    const r = await restoreBackup(a.ctx, bytes);
    // logged in the restored database, so the history shows who restored it and from what
    audit(a.ctx, null, 'backup.restore', 'backup', null, { by: staff.name, from: r.restored.created_at, reason: r.restored.reason, safety_backup: r.safety_backup });
    return r;
  },

  adminBackupRestore: async (a) => {
    const staff = requireStaff(a);
    const bytes = readBackupFile(a.ctx, a.params.name);
    const r = await restoreBackup(a.ctx, bytes);
    audit(a.ctx, null, 'backup.restore', 'backup', a.params.name, { by: staff.name, from: r.restored.created_at, safety_backup: r.safety_backup });
    return r;
  },

  // ---------------- first-start setup wizard ----------------
  setupStatus: ({ ctx, ip }) => ({ needed: !setupDone(ctx), allowed: isServerDevice(ip) }),

  setupComplete: ({ ctx, ip, body }) => {
    if (setupDone(ctx)) throw new ApiError('SETUP_DONE', 'Setup is already finished. Change things in Admin.');
    if (!isServerDevice(ip)) throw new ApiError('FORBIDDEN', 'Finish the setup on the server computer itself (open http://localhost/setup there).');
    ensureOwner(ctx);
    const now = ctx.clock.now();
    const owner = ctx.db
      .prepare(`SELECT id, name, token_version FROM users WHERE role = 'owner' AND active = 1 AND deleted_at IS NULL ORDER BY created_at LIMIT 1`)
      .get() as { id: string; name: string; token_version: number };
    let created: string[] = [];
    const run = ctx.db.transaction(() => {
      const s = getSettingsRow(ctx.db);
      ctx.db
        .prepare(
          `UPDATE settings SET restaurant_name = ?, restaurant_name_ur = ?, address = ?, phone = ?, wifi_ssid = ?, wifi_password = ?, wifi_type = ?,
             default_lang = ?, setup_done = 1, updated_at = ?, menu_version = menu_version + 1 WHERE id = 1`,
        )
        .run(
          body.restaurant_name,
          body.restaurant_name_ur ?? s.restaurant_name_ur,
          body.address ?? s.address,
          body.phone ?? s.phone,
          body.wifi_ssid ?? s.wifi_ssid,
          body.wifi_password ?? s.wifi_password,
          body.wifi_type ?? s.wifi_type,
          body.default_lang ?? s.default_lang,
          now,
        );
      ctx.db
        .prepare('UPDATE users SET name = ?, pin_hash = ?, pin_is_default = 0, failed_attempts = 0, locked_until = NULL, token_version = token_version + 1 WHERE id = ?')
        .run(body.owner_name ?? owner.name, hashPin(body.owner_pin), owner.id);

      // tables "1".."N" (labels that already exist are kept)
      const existing = new Set((ctx.db.prepare('SELECT label FROM tables WHERE deleted_at IS NULL').all() as { label: string }[]).map((r) => r.label));
      const ins = ctx.db.prepare('INSERT INTO tables (id, label, area, seats, qr_token, status, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      for (let n = 1; n <= body.tables; n++) {
        if (existing.has(String(n))) continue;
        const id = ulid(ctx.clock.now());
        ins.run(id, String(n), '', 4, randomToken(16), 'free', n, now);
        created.push(id);
      }

      const pIns = ctx.db.prepare(
        `INSERT INTO printers (id, name, connection, address, paper_width, use_for, active, open_drawer, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const p of body.printers ?? []) {
        pIns.run(ulid(ctx.clock.now()), p.name, p.connection, p.address.trim(), p.paper_width ?? 80, p.use_for ?? 'kitchen', p.active === false ? 0 : 1, p.open_drawer ? 1 : 0, now);
      }
      const menuEmpty = (ctx.db.prepare('SELECT COUNT(*) AS n FROM categories').get() as { n: number }).n === 0;
      if (body.sample_menu && menuEmpty) seedMenu(ctx);
      audit(ctx, owner.id, 'setup.complete', 'settings', '1', {
        sample_menu: !!(body.sample_menu && menuEmpty),
        restaurant_name: body.restaurant_name,
        tables: body.tables,
        tables_created: created.length,
        printers: (body.printers ?? []).length,
      });
    });
    try {
      run();
    } catch (e) {
      created = [];
      throw e;
    }
    for (const id of created) emitTable(ctx, id);
    emitMenu(ctx, 'settings');

    const user = ctx.db.prepare('SELECT id, name, role, token_version FROM users WHERE id = ?').get(owner.id) as { id: string; name: string; role: 'owner'; token_version: number };
    const payload: StaffTokenPayload = { typ: 'staff', uid: user.id, role: user.role, tv: user.token_version, iat: now, exp: now + LIMITS.staffTokenTtlMs };
    return {
      token: signToken(ctx.secret, payload),
      expires_at: payload.exp,
      user: { id: user.id, name: user.name, role: user.role },
      permissions: permissionsOf(user.role),
      tables_created: created.length,
    };
  },
};
