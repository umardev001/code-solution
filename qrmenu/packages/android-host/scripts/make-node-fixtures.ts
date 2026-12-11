/**
 * Fixtures made by the Node server (Version B) for the Kotlin unit tests, so the Android host
 * is checked against the real thing: a PIN hash, a signed login token and a .qrbackup that
 * must restore on the phone. Run once from the repo root when the formats change:
 *
 *   npx tsx packages/android-host/scripts/make-node-fixtures.ts
 */
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, seedDemo } from '../../server-node/src/app.js';
import { hashPin, signToken } from '../../server-node/src/auth.js';
import { createBackup } from '../../server-node/src/backup.js';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, '..', 'jvm', 'src', 'test', 'resources');

const secret = Buffer.alloc(32, 7);
const payload = { typ: 'staff' as const, uid: '01HZY3Q0000000000000000000', role: 'owner' as const, tv: 3, iat: 1767225600000, exp: 1767268800000 };
writeFileSync(
  join(OUT, 'node-fixtures.json'),
  JSON.stringify({ pin: '2580', pin_hash: hashPin('2580'), secret_hex: secret.toString('hex'), payload, token: signToken(secret, payload) }, null, 1) + '\n',
);

const dataDir = mkdtempSync(join(tmpdir(), 'qrmenu-fixture-'));
const server = await createServer({ dataDir, port: 0, host: '127.0.0.1', logger: false, webDir: null });
const fx = seedDemo(server.ctx);
// one photo, so the restore must bring back uploads/ too
const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6300010000050001' + '0d0a2db40000000049454e44ae426082', 'hex');
const { mkdirSync } = await import('node:fs');
mkdirSync(join(server.ctx.uploadsDir, 'items'), { recursive: true });
writeFileSync(join(server.ctx.uploadsDir, 'items', 'fixture.png'), png);
server.ctx.db.prepare('UPDATE items SET image_path = ? WHERE id = ?').run('items/fixture.png', fx.items[0].id);
const b = createBackup(server.ctx, 'manual');
copyFileSync(join(dataDir, 'backups', b.name), join(OUT, 'node-backup.qrbackup'));
await server.close();
rmSync(dataDir, { recursive: true, force: true });
console.log(`wrote node-fixtures.json and node-backup.qrbackup (${b.size} bytes, ${fx.items.length} items)`);
