/**
 * Phase 6 (pilot): Admin → Support (spec "Selling → Support"), staff feedback and the update check.
 * The support zip is made to be sent on WhatsApp, so it holds no PINs, tokens, license keys,
 * secret.key, WiFi password or customer phone numbers.
 */
import { strToU8, zipSync, type Zippable } from 'fflate';
import { ulid, type Feedback, type Role, type SupportInfo } from '@qrmenu/shared';
import { backupsDir, listBackupFiles } from '../backup.js';
import type { Ctx } from '../context.js';
import { schemaVersion } from '../db.js';
import { ApiError } from '../errors.js';
import { deviceCode, licenseStatus } from '../license.js';
import { lanAddresses } from '../netinfo.js';
import { listPrinters } from '../repo/printers.js';
import { audit } from '../repo/misc.js';
import { getSettingsRow, toSettings } from '../repo/settings.js';
import { cachedUpdate, checkUpdate } from '../update.js';
import { resolveServerUrl } from './admin.js';
import { requireStaff, type HandlerMap } from './types.js';
import type { FastifyRequest } from 'fastify';

interface FeedbackRow {
  id: string;
  at: number;
  user_id: string | null;
  user_name: string | null;
  user_role: Role | null;
  category: Feedback['category'];
  text: string;
  screen: string;
  app_version: string;
}

/** the table never grows past this (oldest lines go first) */
const FEEDBACK_KEEP = 1000;

const toFeedback = (r: FeedbackRow): Feedback => ({ ...r });

export function listFeedback(ctx: Ctx, limit: number): Feedback[] {
  return (ctx.db.prepare('SELECT * FROM feedback ORDER BY at DESC, id DESC LIMIT ?').all(limit) as FeedbackRow[]).map(toFeedback);
}

const count = (ctx: Ctx, sql: string, ...args: unknown[]): number => (ctx.db.prepare(sql).get(...args) as { n: number }).n;

function localMidnight(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function supportInfo(ctx: Ctx, req: FastifyRequest): SupportInfo {
  const now = ctx.clock.now();
  const pageCount = ctx.db.pragma('page_count', { simple: true }) as number;
  const pageSize = ctx.db.pragma('page_size', { simple: true }) as number;
  const lastBackup = ctx.backup.lastAt ?? listBackupFiles(backupsDir(ctx.config.dataDir))[0]?.created_at ?? null;
  return {
    app: 'IronicXsoft QR Menu Server (Version B)',
    version: ctx.config.version,
    platform: 'pc',
    device_code: deviceCode(ctx),
    license: licenseStatus(ctx),
    server_url: resolveServerUrl(ctx, req),
    ip_addresses: lanAddresses(),
    port: ctx.port,
    started_at: ctx.startedAt,
    uptime_s: Math.floor((Date.now() - ctx.startedAt) / 1000),
    server_time: now,
    schema_version: schemaVersion(ctx.db),
    db_bytes: pageCount * pageSize,
    last_backup_at: lastBackup,
    ws_clients: ctx.hub.clients.size,
    counts: {
      tables: count(ctx, 'SELECT COUNT(*) n FROM tables WHERE deleted_at IS NULL'),
      items: count(ctx, 'SELECT COUNT(*) n FROM items'),
      staff: count(ctx, 'SELECT COUNT(*) n FROM users WHERE deleted_at IS NULL AND active = 1'),
      orders_today: count(ctx, 'SELECT COUNT(*) n FROM orders WHERE created_at >= ?', localMidnight(now)),
      printers: count(ctx, 'SELECT COUNT(*) n FROM printers WHERE active = 1'),
    },
    errors: ctx.errors.newest(50),
    feedback: listFeedback(ctx, 20),
    update: cachedUpdate(ctx),
  };
}

const json = (v: unknown): Uint8Array => strToU8(JSON.stringify(v, null, 2) + '\n');

const pad = (n: number) => String(n).padStart(2, '0');

const README = `IronicXsoft QR Menu: support logs
==================================
support.json     version, license state, device code, server address, counts, newest errors
errors.jsonl     the server's error log, one JSON line per error (errors.1.jsonl = older)
feedback.json    "Report a problem" messages from the staff screens
settings.json    restaurant settings (WiFi password removed)
printers.json    printers and their state
print-jobs.json  the last 100 print jobs (without slip contents)

Not included: staff PINs, login tokens, license key, secret.key, the database, customer phone numbers.
`;

export function supportZip(ctx: Ctx, req: FastifyRequest): { name: string; data: Buffer } {
  const info = supportInfo(ctx, req);
  const settings = { ...toSettings(getSettingsRow(ctx.db)), wifi_password: '(removed)' };
  const jobs = ctx.db
    .prepare(
      `SELECT j.id, j.kind, j.title, j.status, j.attempts, j.last_error, j.created_at, j.updated_at, p.name printer
         FROM print_jobs j LEFT JOIN printers p ON p.id = j.printer_id ORDER BY j.created_at DESC LIMIT 100`,
    )
    .all();
  const files: Zippable = {
    'README.txt': strToU8(README),
    'support.json': json({ ...info, errors: ctx.errors.newest(200), exported_at: ctx.clock.now() }),
    'feedback.json': json(listFeedback(ctx, FEEDBACK_KEEP)),
    'settings.json': json(settings),
    'printers.json': json(listPrinters(ctx.db)),
    'print-jobs.json': json(jobs),
  };
  const onDisk = ctx.errors.files();
  if (onDisk.length) for (const f of onDisk) files[f.name] = new Uint8Array(f.data);
  else files['errors.jsonl'] = strToU8(ctx.errors.entries.map((e) => JSON.stringify(e)).join('\n') + (ctx.errors.entries.length ? '\n' : ''));
  const d = new Date(ctx.clock.now());
  const name = `qrmenu-support-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.zip`;
  return { name, data: Buffer.from(zipSync(files, { level: 6 })) };
}

export const supportHandlers: HandlerMap = {
  supportInfo: ({ ctx, req }) => supportInfo(ctx, req),

  supportLogs: (a) => {
    const staff = requireStaff(a);
    const z = supportZip(a.ctx, a.req);
    audit(a.ctx, staff.id, 'support.export', 'support', null, { bytes: z.data.length });
    a.reply.header('content-disposition', `attachment; filename="${z.name}"`);
    a.reply.header('cache-control', 'no-store');
    a.reply.type('application/zip');
    return z.data;
  },

  feedbackCreate: (a) => {
    const { ctx, body } = a;
    const staff = requireStaff(a);
    const now = ctx.clock.now();
    // a stuck finger or a script must not fill the disk: 30 messages an hour per person
    if (count(ctx, 'SELECT COUNT(*) n FROM feedback WHERE user_id = ? AND at > ?', staff.id, now - 3600_000) >= 30) {
      throw new ApiError('RATE_LIMITED', 'Too many messages. Please try again later.');
    }
    const row: FeedbackRow = {
      id: ulid(now),
      at: now,
      user_id: staff.id,
      user_name: staff.name,
      user_role: staff.role,
      category: body.category,
      text: body.text,
      screen: body.screen ?? '',
      app_version: ctx.config.version,
    };
    ctx.db.transaction(() => {
      ctx.db
        .prepare('INSERT INTO feedback (id, at, user_id, user_name, user_role, category, text, screen, app_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(row.id, row.at, row.user_id, row.user_name, row.user_role, row.category, row.text, row.screen, row.app_version);
      ctx.db.prepare('DELETE FROM feedback WHERE id NOT IN (SELECT id FROM feedback ORDER BY at DESC, id DESC LIMIT ?)').run(FEEDBACK_KEEP);
    })();
    return { feedback: toFeedback(row) };
  },

  updateCheck: async ({ ctx, query }) => checkUpdate(ctx, (query as { force?: string }).force === '1'),
};
