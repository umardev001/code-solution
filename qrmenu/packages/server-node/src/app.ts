/**
 * Version B server: Fastify (HTTP) + ws (WebSocket /ws) + better-sqlite3.
 * Routes are registered from the shared contract table (packages/shared/src/contract.ts),
 * so every endpoint gets the same auth, role check and zod validation.
 */
import { createServer as createNetServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { WebSocketServer, type WebSocket } from 'ws';
import type { IncomingMessage } from 'node:http';
import type { z } from 'zod';
import { API_PREFIX, BACKUP_MAX_BYTES, can, DEVICE_ID_HEADER, ENDPOINTS, LIMITS, WS_PATH, type Endpoint, type Permission } from '@qrmenu/shared';
import { bearer, loadSecret, verifyToken, type CustomerTokenPayload, type StaffTokenPayload } from './auth.js';
import { newBackupState, runAutoBackup, writeBackupFile } from './backup.js';
import { Clock } from './clock.js';
import { loadConfig, type ServerConfig } from './config.js';
import { defaultLimits, type Ctx } from './context.js';
import { migrate, openDatabase, schemaVersion, type DB } from './db.js';
import { touchLicense } from './license.js';
import { LATEST_SCHEMA_VERSION } from './migrations.js';
import { ApiError } from './errors.js';
import { ErrorLog, logError } from './errorlog.js';
import { newUpdateState } from './update.js';
import { Hub, type HubClient } from './hub.js';
import { getUserRow, touchDevice } from './repo/misc.js';
import { getSessionRow, getTableRow, sessionClosedSince, type SessionRow } from './repo/tables.js';
import { PrintQueue } from './print/queue.js';
import { adminHandlers } from './routes/admin.js';
import { billingHandlers } from './routes/billing.js';
import { printingHandlers } from './routes/printing.js';
import { publicHandlers } from './routes/public.js';
import { runCallExpiry, staffHandlers } from './routes/staff.js';
import { supportHandlers } from './routes/support.js';
import { systemHandlers } from './routes/system.js';
import { testHandlers } from './routes/test.js';
import type { CustomerAuth, HandlerMap, StaffAuth } from './routes/types.js';
import { ensureOwner } from './seed.js';

/** data-dir file with the app version that last ran (an update backs up first, spec Section 9) */
export const APP_VERSION_FILE = 'app-version.txt';
/** data-dir file with the port chosen in 'auto' mode, so QR cards keep working after a restart */
export const PORT_FILE = 'port.txt';

export { loadConfig, type ServerConfig } from './config.js';
export { seedDemo, wipeData, DEFAULT_OWNER_PIN } from './seed.js';
export type { Ctx } from './context.js';

const HANDLERS: HandlerMap = { ...publicHandlers, ...staffHandlers, ...billingHandlers, ...printingHandlers, ...adminHandlers, ...systemHandlers, ...supportHandlers, ...testHandlers };

export interface QrMenuServer {
  app: FastifyInstance;
  ctx: Ctx;
  /** the live database (a restore swaps it: always read it from here or ctx.db) */
  readonly db: DB;
  /** start listening; returns the port actually used */
  listen(): Promise<number>;
  close(): Promise<void>;
}

function parseWith<T>(schema: z.ZodType<T>, data: unknown, where: string): T {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new ApiError('VALIDATION_ERROR', `Invalid ${where}`, {
      where,
      issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return r.data;
}

function deviceIdOf(req: { headers: IncomingMessage['headers'] }, ip: string): string {
  const raw = req.headers[DEVICE_ID_HEADER];
  if (typeof raw === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(raw)) return raw;
  return `ip:${ip}`;
}

function staffFromToken(ctx: Ctx, token: string): StaffAuth {
  const p = verifyToken(ctx.secret, token, ctx.clock.now());
  if (p.typ !== 'staff') throw new ApiError('UNAUTHORIZED', 'Staff login required');
  const user = getUserRow(ctx.db, (p as StaffTokenPayload).uid);
  if (!user || !user.active || user.token_version !== p.tv) throw new ApiError('UNAUTHORIZED', 'Your login has ended. Please log in again.');
  return { id: user.id, name: user.name, role: user.role, exp: p.exp, pinIsDefault: user.pin_is_default === 1 };
}

/** Customer token -> table + session. A closed session makes the token useless (spec Section 11). */
function customerFromToken(ctx: Ctx, token: string): CustomerAuth {
  const p = verifyToken(ctx.secret, token, ctx.clock.now());
  if (p.typ !== 'cust') throw new ApiError('UNAUTHORIZED', 'Scan the table QR code first');
  const payload = p as CustomerTokenPayload;
  const table = getTableRow(ctx.db, payload.tid);
  if (!table) throw new ApiError('SESSION_CLOSED', 'This table no longer exists. Please scan the QR again.');
  let session: SessionRow | null = null;
  let tableNow = table;
  if (payload.sid) {
    session = getSessionRow(ctx.db, payload.sid) ?? null;
    // table merged into another one: the phones follow the session they were merged into
    for (let hops = 0; session && session.status === 'closed' && session.merged_into && hops < 5; hops++) {
      session = getSessionRow(ctx.db, session.merged_into) ?? null;
    }
    if (!session || session.status === 'closed') throw new ApiError('SESSION_CLOSED', 'This table session has ended. Please scan the QR again.');
    // table transferred: the session (and the phones) moved to another table
    if (session.table_id && session.table_id !== table.id) tableNow = getTableRow(ctx.db, session.table_id) ?? table;
  } else {
    if (sessionClosedSince(ctx.db, table.id, payload.iat)) throw new ApiError('SESSION_CLOSED', 'This table session has ended. Please scan the QR again.');
    const current = table.current_session_id ? getSessionRow(ctx.db, table.current_session_id) : undefined;
    if (current && current.status !== 'closed') session = current;
  }
  return { table: tableNow, session, payload };
}

function authenticate(ctx: Ctx, req: FastifyRequest, ep: Endpoint): { staff: StaffAuth | null; customer: CustomerAuth | null } {
  if (ep.auth === 'none') return { staff: null, customer: null };
  const token = bearer(req.headers.authorization);
  if (!token) throw new ApiError('UNAUTHORIZED', ep.auth === 'staff' ? 'Staff login required' : 'Scan the table QR code first');
  if (ep.auth === 'staff') {
    const staff = staffFromToken(ctx, token);
    if (ep.permission) {
      const perms = (Array.isArray(ep.permission) ? ep.permission : [ep.permission]) as Permission[];
      if (!perms.some((p) => can(staff.role, p))) throw new ApiError('FORBIDDEN', 'Your role is not allowed to do this');
    }
    return { staff, customer: null };
  }
  return { staff: null, customer: customerFromToken(ctx, token) };
}

async function portIsFree(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createNetServer();
    s.once('error', () => resolve(false));
    s.listen(port, host, () => s.close(() => resolve(true)));
  });
}

export async function createServer(overrides: Partial<ServerConfig> & { inMemory?: boolean } = {}): Promise<QrMenuServer> {
  const config: ServerConfig = { ...loadConfig(), ...overrides };
  const db = openDatabase(overrides.inMemory ? ':memory:' : config.dataDir, { migrate: false });
  const clock = new Clock();
  const uploadsDir = join(config.dataDir, 'uploads');
  mkdirSync(uploadsDir, { recursive: true });
  // spec Section 9: an update installed over an old version backs up the data before migrating it
  // (also when only the app changed: a new installer over the old one, schema unchanged)
  const oldVersion = schemaVersion(db);
  const versionFile = join(config.dataDir, APP_VERSION_FILE);
  const lastApp = !overrides.inMemory && existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : '';
  const schemaUpdate = oldVersion > 0 && oldVersion < LATEST_SCHEMA_VERSION;
  const appUpdate = oldVersion > 0 && lastApp !== '' && lastApp !== config.version;
  if (!overrides.inMemory && (schemaUpdate || appUpdate)) {
    const b = writeBackupFile({ db, dataDir: config.dataDir, uploadsDir, now: clock.now(), appVersion: lastApp || config.version }, 'before-update');
    if (config.logger) console.warn(`[qrmenu] Update ${lastApp || 'old'} -> ${config.version} (database ${oldVersion} -> ${LATEST_SCHEMA_VERSION}): backup ${b.name} made first.`);
  }
  try {
    migrate(db);
  } catch (e) {
    db.close();
    throw e;
  }
  if (!overrides.inMemory && lastApp !== config.version) writeFileSync(versionFile, config.version + '\n');
  const ctx: Ctx = {
    db,
    clock,
    config,
    secret: loadSecret(overrides.inMemory ? ':memory:' : config.dataDir),
    hub: new Hub(clock),
    limits: defaultLimits(),
    startedAt: Date.now(),
    port: typeof config.port === 'number' ? config.port : 80,
    uploadsDir,
    printer: undefined as unknown as PrintQueue,
    backup: newBackupState(),
    hostStatus: null,
    errors: new ErrorLog(overrides.inMemory ? null : config.dataDir),
    update: newUpdateState(),
  };
  ctx.printer = new PrintQueue(ctx);
  touchLicense(ctx);
  if (ensureOwner(ctx) && config.logger) {
    console.warn('[qrmenu] First start: created user "Owner" with PIN 1234. Change it in Admin > Staff.');
  }

  const app = Fastify({
    // warn level: no per-request lines (a busy restaurant makes thousands), errors still logged
    logger: config.logger ? { level: 'warn' } : false,
    bodyLimit: 64 * 1024,
  });

  // raw image uploads (max 1 MB)
  app.addContentTypeParser(['image/jpeg', 'image/png', 'image/webp'], { parseAs: 'buffer', bodyLimit: LIMITS.imageMaxBytes }, (_req, body, done) => done(null, body));
  // raw files (backup restore, max 512 MB)
  app.addContentTypeParser(['application/octet-stream', 'application/zip', 'application/x-zip-compressed'], { parseAs: 'buffer', bodyLimit: BACKUP_MAX_BYTES }, (_req, body, done) =>
    done(null, body),
  );

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ApiError) {
      return reply.code(err.status).send({ error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) } });
    }
    const e = err as { code?: string; statusCode?: number; message: string };
    if (e.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return reply.code(413).send({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' } });
    if (e.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') return reply.code(415).send({ error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Unsupported content type' } });
    if (e.code === 'SQLITE_CONSTRAINT_UNIQUE') return reply.code(409).send({ error: { code: 'CONFLICT', message: 'Already exists' } });
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: e.message } });
    }
    req.log.error(err);
    logError(ctx, `${req.method} ${req.routeOptions?.url ?? req.url.split('?')[0]}`, err);
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Something went wrong on the server' } });
  });

  // ---- contract routes ----
  for (const ep of ENDPOINTS as readonly Endpoint[]) {
    if (ep.testOnly && !config.testApi) continue;
    const handler = HANDLERS[ep.id as keyof HandlerMap];
    if (!handler) throw new Error(`No handler for endpoint ${ep.id}`);
    app.route({
      method: ep.method,
      url: API_PREFIX + ep.path,
      ...(ep.bodyKind === 'image' ? { bodyLimit: LIMITS.imageMaxBytes } : ep.bodyKind === 'file' ? { bodyLimit: BACKUP_MAX_BYTES } : {}),
      handler: async (req, reply) => {
        const { staff, customer } = authenticate(ctx, req, ep);
        const params = (req.params ?? {}) as Record<string, string>;
        for (const [k, v] of Object.entries(params)) {
          if (typeof v !== 'string' || v.length < 1 || v.length > 64) throw new ApiError('VALIDATION_ERROR', `Invalid ${k}`);
        }
        const query = ep.query ? parseWith(ep.query, req.query ?? {}, 'query') : {};
        let body: unknown;
        if (ep.bodyKind === 'image') {
          if (!Buffer.isBuffer(req.body)) throw new ApiError('UNSUPPORTED_MEDIA_TYPE', 'Send the image as image/jpeg, image/png or image/webp');
          body = req.body;
        } else if (ep.bodyKind === 'file') {
          if (!Buffer.isBuffer(req.body)) throw new ApiError('UNSUPPORTED_MEDIA_TYPE', 'Send the file as application/octet-stream');
          body = req.body;
        } else if (ep.body) {
          body = parseWith(ep.body, req.body ?? {}, 'body');
        }
        const ip = req.ip;
        // the Staff app's connect page (another origin) checks servers with /ping
        if (ep.id === 'ping') reply.header('access-control-allow-origin', '*');
        const result = await handler({ ctx, req, reply, params, query, body, staff, customer, deviceId: deviceIdOf(req, ip), ip });
        if (reply.sent) return reply;
        reply.code(ep.status ?? 200);
        return result;
      },
    });
  }

  // spec Section 10: customer phone opens /ping -> "OK + server time"
  app.get('/ping', async (_req, reply) => {
    reply.header('access-control-allow-origin', '*');
    return { ok: true, server_time: ctx.clock.now(), version: config.version, app: 'IronicXsoft QR Menu' };
  });

  // ---- static: uploaded photos (ETag + cache) ----
  await app.register(fastifyStatic, {
    root: uploadsDir,
    prefix: '/uploads/',
    decorateReply: false,
    etag: true,
    lastModified: true,
    maxAge: '7d',
    index: false,
  });

  // ---- static: the web UI (fonts and scripts bundled, no CDN) ----
  if (config.webDir) {
    await app.register(fastifyStatic, {
      root: config.webDir,
      prefix: '/',
      index: false,
      wildcard: true,
      setHeaders(reply, path) {
        // hashed files in /assets never change; index.html must always be re-checked
        if (/[\\/]assets[\\/]/.test(path)) reply.header('Cache-Control', 'public, max-age=31536000, immutable');
        else reply.header('Cache-Control', 'no-cache');
      },
    });
  }

  // "/" itself: the static plugin answers a directory with 403 when index is off
  if (config.webDir) {
    app.get('/', (_req, reply) => reply.header('Cache-Control', 'no-cache').type('text/html; charset=utf-8').sendFile('index.html'));
  }

  app.setNotFoundHandler((req, reply) => {
    const url = req.url;
    const isApi = url.startsWith('/api/') || url.startsWith('/uploads/') || url === WS_PATH;
    if (!isApi && req.method === 'GET' && config.webDir) {
      reply.header('Cache-Control', 'no-cache');
      return reply.type('text/html; charset=utf-8').sendFile('index.html');
    }
    return reply.code(404).send({ error: { code: 'NOT_FOUND', message: `No route ${req.method} ${url.split('?')[0]}` } });
  });

  // ---- WebSocket /ws ----
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  app.server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== WS_PATH) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => onWsConnection(ctx, ws, req, url));
  });

  const timers = [
    setInterval(() => ctx.hub.heartbeat(), 25_000),
    setInterval(() => {
      try {
        runCallExpiry(ctx);
      } catch (e) {
        app.log.error(e);
        logError(ctx, 'calls', e);
      }
    }, 30_000),
    // spec Section 9: backup every 2 hours (checked every minute)
    setInterval(() => {
      if (!overrides.inMemory) {
        try {
          runAutoBackup(ctx);
        } catch (e) {
          logError(ctx, 'backup', e);
        }
      }
    }, 60_000),
  ];
  for (const t of timers) t.unref();
  ctx.printer.start();

  let closed = false;
  return {
    app,
    ctx,
    get db() {
      return ctx.db;
    },
    async listen() {
      let port: number;
      if (config.port === 'auto') {
        // keep the port the QR cards were printed with: the last one used, then 80, then 8080
        const portFile = join(config.dataDir, PORT_FILE);
        const last = !overrides.inMemory && existsSync(portFile) ? Number(readFileSync(portFile, 'utf8').trim()) : 0;
        const candidates = [...new Set([last, 80, 8080].filter((p) => Number.isInteger(p) && p > 0 && p < 65536))];
        port = 8080;
        for (const p of candidates) {
          if (await portIsFree(p, config.host)) {
            port = p;
            break;
          }
        }
        if (last && port !== last && config.logger) console.warn(`[qrmenu] Port ${last} is busy, using ${port}: printed QR cards with port ${last} will not open until it is free again.`);
        if (!overrides.inMemory && port !== last) writeFileSync(portFile, `${port}\n`);
      } else {
        port = config.port;
      }
      await app.listen({ port, host: config.host });
      ctx.port = (app.server.address() as AddressInfo).port;
      return ctx.port;
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const t of timers) clearInterval(t);
      await ctx.printer.stop();
      ctx.hub.closeAll();
      wss.close();
      await app.close();
      try {
        ctx.db.pragma('wal_checkpoint(TRUNCATE)');
      } catch {
        /* in-memory */
      }
      ctx.db.close();
    },
  };
}

function onWsConnection(ctx: Ctx, ws: WebSocket, req: IncomingMessage, url: URL): void {
  const send = (o: unknown) => ws.readyState === 1 && ws.send(JSON.stringify(o));
  const ip = req.socket.remoteAddress ?? '';
  let client: HubClient;
  try {
    const staffToken = url.searchParams.get('token');
    const sessionToken = url.searchParams.get('session_token');
    if (staffToken) {
      const staff = staffFromToken(ctx, staffToken);
      const rawId = url.searchParams.get('device_id') ?? '';
      const deviceId = /^[A-Za-z0-9_-]{8,64}$/.test(rawId) ? rawId : null;
      if (deviceId) touchDevice(ctx, deviceId, 'staff', ip, (url.searchParams.get('device_name') ?? `${staff.name} (${staff.role})`).slice(0, 80));
      client = { ws, kind: 'staff', role: staff.role, userId: staff.id, sessionId: null, deviceId, channels: Hub.channelsFor('staff', staff.role, null), alive: true, exp: staff.exp };
    } else if (sessionToken) {
      const cust = customerFromToken(ctx, sessionToken);
      const sid = cust.session?.id ?? null;
      client = { ws, kind: 'customer', role: null, userId: null, sessionId: sid, deviceId: null, channels: Hub.channelsFor('customer', null, sid), alive: true, exp: cust.payload.exp };
    } else {
      client = { ws, kind: 'public', role: null, userId: null, sessionId: null, deviceId: null, channels: Hub.channelsFor('public', null, null), alive: true, exp: null };
    }
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError('UNAUTHORIZED', 'Invalid token');
    send({ type: 'error', code: err.code, message: err.message });
    ws.close(4000 + (err.status % 1000), err.code);
    return;
  }

  ctx.hub.add(client);
  ws.on('pong', () => {
    client.alive = true;
  });
  ws.on('message', (raw) => {
    client.alive = true;
    try {
      const msg = JSON.parse(String(raw)) as { type?: string };
      if (msg.type === 'ping') send({ type: 'pong', server_time: ctx.clock.now() });
    } catch {
      /* ignore garbage */
    }
  });
  ws.on('close', () => ctx.hub.remove(client));
  ws.on('error', () => ctx.hub.remove(client));
  send({
    type: 'hello',
    server_time: ctx.clock.now(),
    seq: ctx.hub.currentSeq,
    kind: client.kind,
    role: client.role,
    session_id: client.sessionId,
    channels: [...client.channels],
  });
  // the Android host tells staff screens about its battery / IP at once
  if (ctx.hostStatus && client.kind === 'staff') send({ type: 'host.status', seq: ctx.hub.currentSeq, at: ctx.clock.now(), data: ctx.hostStatus });
}
