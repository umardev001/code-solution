/**
 * Backup made on the Android host (Kotlin) -> restored on the PC server (Node). The other
 * direction is a Kotlin unit test (node-backup.qrbackup). Needs a Kotlin host with the test
 * API on HOST_URL (default http://127.0.0.1:8097). Run from the repo root:
 *
 *   HOST_URL=http://127.0.0.1:8097 npx tsx packages/android-host/scripts/cross-backup-check.ts
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../../server-node/src/app.js';

const HOST = (process.env.HOST_URL ?? 'http://127.0.0.1:8097').replace(/\/+$/, '');

async function call(base: string, method: string, path: string, opts: { token?: string; json?: unknown; raw?: Uint8Array } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.raw) {
    headers['content-type'] = 'application/octet-stream';
    body = opts.raw;
  } else if (opts.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.json);
  }
  const res = await fetch(`${base}/api/v1${path}`, { method, headers, body });
  if (!res.ok) throw new Error(`${method} ${base}${path}: ${res.status} ${await res.text()}`);
  return res;
}

const login = async (base: string, userId: string, pin: string) => (await (await call(base, 'POST', '/auth/login', { json: { user_id: userId, pin } })).json()).token as string;

// 1. demo data on the Kotlin host, one order, then its backup
const fx = await (await call(HOST, 'POST', '/__test__/reset', { json: {} })).json();
const owner = fx.users.find((u: { role: string }) => u.role === 'owner');
const ktToken = await login(HOST, owner.id, '1234');
const join1 = await (await call(HOST, 'POST', '/public/session/join', { json: { table: '1', qr_token: fx.tables[0].qr_token } })).json();
await call(HOST, 'POST', '/public/orders', { token: join1.session_token, json: { items: [{ item_id: fx.items[0].id, qty: 2 }] } });
const backup = new Uint8Array(await (await call(HOST, 'GET', '/admin/backup', { token: ktToken })).arrayBuffer());

// 2. a fresh PC server restores it
const dataDir = mkdtempSync(join(tmpdir(), 'qrmenu-cross-'));
const server = await createServer({ dataDir, port: 0, host: '127.0.0.1', logger: false, webDir: null });
const port = await server.listen();
const pc = `http://127.0.0.1:${port}`;
try {
  const pcOwner = server.ctx.db.prepare(`SELECT id FROM users WHERE role = 'owner'`).get() as { id: string };
  const pcToken = await login(pc, pcOwner.id, '1234');
  const r = await (await call(pc, 'POST', '/admin/restore', { token: pcToken, raw: backup })).json();
  if (r.restored.host === 'node') throw new Error('backup did not come from the Kotlin host');
  // 3. the restored PC server has the phone's data; staff log in with their PINs
  const t2 = await login(pc, owner.id, '1234');
  const items = (await (await call(pc, 'GET', '/admin/items', { token: t2 })).json()).items;
  const orders = (await (await call(pc, 'GET', '/orders?status=pending_approval,new', { token: t2 })).json()).orders;
  if (items.length !== fx.items.length) throw new Error(`items ${items.length} != ${fx.items.length}`);
  if (orders.length !== 1) throw new Error(`orders ${orders.length} != 1`);
  console.log(`OK: backup from the ${r.restored.host} host (${backup.length} bytes) restored on the PC server: ${items.length} items, ${orders.length} order, PIN login works`);
} finally {
  await server.close();
  rmSync(dataDir, { recursive: true, force: true });
}
