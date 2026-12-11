#!/usr/bin/env node
/**
 * IronicXsoft QR Menu: license tool (spec "Selling": "Private key kabhi app ya code repository
 * mein na ho. License banane wala chhota tool alag rahe.").
 *
 * Runs on YOUR computer only, with Node 18+ and no packages. It never goes inside the app.
 *
 *   keygen  [--out <folder outside the repo>]        make the signing key pair (once)
 *   issue   --key <private.pem> --device QRM-XXXX-XXXX-XXXX --edition lite|pro
 *           [--tables N] (--expires YYYY-MM-DD | --days N | --lifetime) [--customer "Name"]
 *           [--features a,b] [--id LIC-...]          print a license key for one device
 *   verify  <key> [--pub <base64>]                   check a key and show what is inside
 *   device  <raw machine id>                         device code of a raw machine id (support)
 *
 * The key format matches packages/shared (LICENSE_KEY_PREFIX, LicensePayloadSchema):
 *   "QRM1." + base64url(payload JSON) + "." + base64url(Ed25519 signature of the payload bytes)
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const PUBLIC_KEY_FILE = join(REPO, 'packages', 'shared', 'src', 'license-key.ts');
const PREFIX = 'QRM1.';
const DEVICE_RE = /^QRM-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

const b64url = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const today = () => new Date().toISOString().slice(0, 10);

function die(msg) {
  console.error(`license-tool: ${msg}`);
  process.exit(1);
}

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[k] = true;
      else out[k] = argv[++i];
    } else out._.push(a);
  }
  return out;
}

/** true when `p` is inside this repository (the private key must never be there) */
function insideRepo(p) {
  const real = (x) => {
    let cur = resolve(x);
    while (!existsSync(cur)) cur = dirname(cur);
    return join(realpathSync(cur), relative(cur, resolve(x)));
  };
  const rel = relative(real(REPO), real(p));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** raw 32-byte public key (base64) from a KeyObject */
function rawPublic(pub) {
  const der = pub.export({ format: 'der', type: 'spki' });
  return der.subarray(der.length - 32).toString('base64');
}

function publicFromRaw(b64) {
  const raw = Buffer.from(b64, 'base64');
  if (raw.length !== 32) die('the public key must be 32 bytes (base64)');
  return createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });
}

function repoPublicKey() {
  const m = /LICENSE_PUBLIC_KEY\s*=\s*'([^']*)'/.exec(readFileSync(PUBLIC_KEY_FILE, 'utf8'));
  return m?.[1] ?? '';
}

export function deviceCodeFrom(raw) {
  const h = createHash('sha256').update(`qrmenu-device:${raw.trim().toLowerCase()}`).digest();
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of h) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < 12) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
    if (out.length >= 12) break;
  }
  return `QRM-${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8, 12)}`;
}

export function makeKey(payload, privateKey) {
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  return `${PREFIX}${b64url(bytes)}.${b64url(sign(null, bytes, privateKey))}`;
}

export function readKey(key, publicKeys) {
  const k = key.replace(/\s+/g, '');
  if (!k.startsWith(PREFIX)) throw new Error('not a QR Menu license key (it starts with QRM1.)');
  const [p, s, extra] = k.slice(PREFIX.length).split('.');
  if (!p || !s || extra !== undefined) throw new Error('the key is incomplete');
  const bytes = fromB64url(p);
  const sig = fromB64url(s);
  const ok = sig.length === 64 && publicKeys.some((pk) => verify(null, bytes, pk, sig));
  return { ok, payload: JSON.parse(bytes.toString('utf8')) };
}

function keygen(o) {
  const out = resolve(typeof o.out === 'string' ? o.out : join(homedir(), '.qrmenu-license'));
  if (insideRepo(out)) die(`refusing to write the private key inside the code repository (${out}). Use --out with a folder outside it.`);
  const file = join(out, 'qrmenu-license-private.pem');
  if (existsSync(file) && !o.force) die(`${file} already exists. Every license you issued is signed with it: keep it. (--force makes a new pair; old keys then stop working in new builds.)`);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  mkdirSync(out, { recursive: true, mode: 0o700 });
  writeFileSync(file, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  const pub = rawPublic(publicKey);
  writeFileSync(join(out, 'qrmenu-license-public.txt'), `${pub}\n`);
  if (!o['no-write']) {
    const src = readFileSync(PUBLIC_KEY_FILE, 'utf8').replace(/LICENSE_PUBLIC_KEY\s*=\s*'[^']*'/, `LICENSE_PUBLIC_KEY = '${pub}'`);
    writeFileSync(PUBLIC_KEY_FILE, src);
  }
  console.log(`Private key: ${file}`);
  console.log('  Keep it secret and make a backup copy (USB). Never put it in the app or in git.');
  console.log(`Public key:  ${pub}`);
  if (!o['no-write']) {
    console.log(`  Written to ${relative(process.cwd(), PUBLIC_KEY_FILE)}. Now:`);
    console.log('    npx tsx packages/android-host/scripts/export-resources.ts   (Android contract.json)');
    console.log('    npm run build                                               (then build the installers / APK)');
  }
}

function issue(o) {
  if (typeof o.key !== 'string') die('--key <private.pem> is needed');
  if (insideRepo(o.key)) console.warn('license-tool: WARNING: the private key is inside the code repository. Move it out.');
  const privateKey = createPrivateKey(readFileSync(o.key));
  const device = String(o.device ?? '').trim().toUpperCase();
  if (!DEVICE_RE.test(device)) die('--device QRM-XXXX-XXXX-XXXX (from Admin → License on the customer\'s server)');
  const edition = o.edition ?? 'pro';
  if (edition !== 'lite' && edition !== 'pro') die('--edition lite (Android phone server) or pro (PC server)');
  const tables = o.tables === undefined || o.tables === true ? 0 : Number(o.tables);
  if (!Number.isInteger(tables) || tables < 0 || tables > 10000) die('--tables must be a whole number (0 = no limit)');
  let expires = null;
  if (o.lifetime) expires = null;
  else if (typeof o.expires === 'string') {
    if (!DAY_RE.test(o.expires) || Number.isNaN(Date.parse(`${o.expires}T00:00:00Z`))) die('--expires YYYY-MM-DD');
    expires = o.expires;
  } else if (o.days !== undefined) {
    const d = Number(o.days);
    if (!Number.isInteger(d) || d < 1) die('--days must be a whole number');
    expires = new Date(Date.now() + (d - 1) * 86_400_000).toISOString().slice(0, 10);
  } else die('say how long: --expires YYYY-MM-DD, --days N or --lifetime');
  const customer = typeof o.customer === 'string' ? o.customer.slice(0, 120) : '';
  const features = typeof o.features === 'string' ? o.features.split(',').map((s) => s.trim()).filter(Boolean) : ['all'];
  const id = typeof o.id === 'string' ? o.id : `LIC-${today().replace(/-/g, '')}-${randomBytes(3).toString('hex').toUpperCase()}`;
  const payload = { v: 1, id, device, edition, tables, expires, features, customer, issued: today() };
  const key = makeKey(payload, privateKey);
  // check it with the public key of this private key before handing it out
  if (!readKey(key, [createPublicKey(privateKey)]).ok) die('internal error: the new key does not verify');
  const repoPub = repoPublicKey();
  if (repoPub && repoPub !== rawPublic(createPublicKey(privateKey))) console.warn('license-tool: WARNING: this private key does not match LICENSE_PUBLIC_KEY in packages/shared: the app will reject this key.');
  console.error(`${id} · ${edition} · ${tables || 'any number of'} tables · ${expires ? `until ${expires}` : 'lifetime'}${customer ? ` · ${customer}` : ''} · ${device}`);
  console.log(key);
}

function verifyCmd(o) {
  const key = o._[1];
  if (!key) die('verify <key>');
  const pub = typeof o.pub === 'string' ? o.pub : repoPublicKey();
  if (!pub) die('no public key: pass --pub <base64> or run keygen first');
  try {
    const r = readKey(key, [publicFromRaw(pub)]);
    console.log(JSON.stringify(r.payload, null, 2));
    console.log(r.ok ? 'Signature: OK' : 'Signature: NOT VALID for this public key');
    process.exit(r.ok ? 0 : 2);
  } catch (e) {
    die(e.message);
  }
}

const HELP = `IronicXsoft QR Menu license tool (keep it and the private key on your own PC)

  node license-tool.mjs keygen [--out <folder outside the repo>] [--no-write] [--force]
  node license-tool.mjs issue --key <private.pem> --device QRM-XXXX-XXXX-XXXX --edition pro \\
       --tables 20 --expires 2027-12-31 --customer "City Cafe"      (or --days 365 / --lifetime)
  node license-tool.mjs verify <key> [--pub <base64>]
  node license-tool.mjs device <raw machine id>`;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const o = args(process.argv.slice(2));
  switch (o._[0]) {
    case 'keygen':
      keygen(o);
      break;
    case 'issue':
      issue(o);
      break;
    case 'verify':
      verifyCmd(o);
      break;
    case 'device':
      if (!o._[1]) die('device <raw machine id>');
      console.log(deviceCodeFrom(o._.slice(1).join(' ')));
      break;
    default:
      console.log(HELP);
      process.exit(o._[0] ? 1 : 0);
  }
}
