/**
 * Writes the shared contract as JSON resources for the Kotlin host (Version A), so the
 * Android server checks exactly the same endpoints, roles, request schemas, limits and
 * database migrations as the Node server (Version B). Run from the repo root:
 *
 *   npx tsx packages/android-host/scripts/export-resources.ts          (write)
 *   npx tsx packages/android-host/scripts/export-resources.ts --check  (fail if out of date)
 *
 * CI runs --check, so the files in git can never drift from packages/shared.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  API_PREFIX,
  API_VERSION,
  BACKUP_APP_NAME,
  BACKUP_AUTO_EVERY_MS,
  BACKUP_EXT,
  BACKUP_FORMAT,
  BACKUP_KEEP,
  BACKUP_MAX_BYTES,
  BACKUP_NAME_RE,
  DEVICE_ID_HEADER,
  ENDPOINTS,
  ERROR_HTTP_STATUS,
  EVENT_ROLES,
  ITEM_TAGS,
  LIMITS,
  LICENSE_KEY_PREFIX,
  LICENSE_PUBLIC_KEY,
  TRIAL_DAYS,
  PERMISSION_MATRIX,
  UPDATE_CHECK_HOURS,
  UPDATE_FEED_URL,
  ROLES,
  STATUS_TRANSITIONS,
  WS_PATH,
  type Endpoint,
} from '../../shared/src/index.js';
import { calculateBill, discountPercentBp, type BillSettings, type Discount } from '../../shared/src/bill.js';
import { LATEST_SCHEMA_VERSION, MIGRATIONS } from '../../server-node/src/migrations.js';
import { deviceCodeFrom } from '../../server-node/src/license.js';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, '..', 'server', 'src', 'main', 'resources', 'qrmenu');
const check = process.argv.includes('--check');

type Json = Record<string, unknown>;

/** JSON Schema of the request (input) side, marking strings zod trims with x-trim. */
function inputSchema(schema: z.ZodType): Json {
  const s = z.toJSONSchema(schema, {
    io: 'input',
    unrepresentable: 'any',
    override: (ctx) => {
      const def = (ctx.zodSchema as unknown as { _zod: { def: { type: string; checks?: { _zod: { def: { check: string } } }[] } } })._zod.def;
      if (def.type === 'string' && def.checks?.some((c) => c._zod.def.check === 'overwrite')) {
        (ctx.jsonSchema as Json)['x-trim'] = true;
      }
    },
  }) as Json;
  delete s.$schema;
  return s;
}

const endpoints = (ENDPOINTS as readonly Endpoint[]).map((e) => ({
  id: e.id,
  method: e.method,
  path: e.path,
  auth: e.auth,
  permissions: e.permission ? (Array.isArray(e.permission) ? [...e.permission] : [e.permission]) : [],
  bodyKind: e.bodyKind ?? (e.body ? 'json' : null),
  responseKind: e.responseKind ?? 'json',
  csv: e.csv ?? false,
  status: e.status ?? 200,
  testOnly: e.testOnly ?? false,
  query: e.query ? inputSchema(e.query) : null,
  body: e.body ? inputSchema(e.body) : null,
}));

const contract = {
  generatedFrom: 'packages/shared (do not edit: run packages/android-host/scripts/export-resources.ts)',
  apiPrefix: API_PREFIX,
  apiVersion: API_VERSION,
  wsPath: WS_PATH,
  deviceIdHeader: DEVICE_ID_HEADER,
  roles: ROLES,
  permissions: PERMISSION_MATRIX,
  errorStatus: ERROR_HTTP_STATUS,
  eventRoles: EVENT_ROLES,
  statusTransitions: STATUS_TRANSITIONS,
  itemTags: ITEM_TAGS,
  limits: LIMITS,
  backup: {
    ext: BACKUP_EXT,
    appName: BACKUP_APP_NAME,
    format: BACKUP_FORMAT,
    keep: BACKUP_KEEP,
    autoEveryMs: BACKUP_AUTO_EVERY_MS,
    maxBytes: BACKUP_MAX_BYTES,
    nameRe: BACKUP_NAME_RE.source,
  },
  license: {
    /** Ed25519 public key (base64 of 32 bytes); empty until the license tool "keygen" was run */
    publicKey: LICENSE_PUBLIC_KEY,
    keyPrefix: LICENSE_KEY_PREFIX,
    trialDays: TRIAL_DAYS,
  },
  release: {
    /** the update feed (packages/shared/src/release.ts); empty = no update check */
    updateUrl: UPDATE_FEED_URL,
    checkHours: UPDATE_CHECK_HOURS,
  },
  endpoints,
};

const migrations = {
  generatedFrom: 'packages/server-node/src/migrations.ts (do not edit)',
  latest: LATEST_SCHEMA_VERSION,
  migrations: MIGRATIONS,
};

/**
 * Bill vectors for the Kotlin unit tests: the TypeScript calculateBill (checked by hand in
 * packages/shared) on 600 seeded random bills. Kotlin must give exactly the same paisa.
 */
function billVectors() {
  let seed = 20260101;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const pick = <T,>(a: readonly T[]): T => a[rnd(a.length)];
  const cases = [];
  for (let i = 0; i < 600; i++) {
    const settings: BillSettings = {
      tax_rate_bp: pick([0, 500, 1300, 1500, 1600, 1700, 1650]),
      tax_inclusive: rnd(3) === 0,
      tax_on_service_charge: rnd(2) === 0,
      service_charge_bp: pick([0, 0, 500, 750, 1000, 1250]),
      rounding: pick([0, 0, 100, 500, 1000]),
    };
    const subtotal = pick([0, 1, 99, 12345, 55000, 100000, 123450, 999999, 2500050]) + rnd(5000);
    const kind = rnd(4);
    const discount: Discount | null =
      kind === 0 ? null : kind === 1 ? { type: 'percent', value: pick([0, 500, 1000, 1250, 3333, 10000]) } : { type: 'amount', value: pick([0, 100, 5000, 15000, 99999999]) };
    const order_type = pick(['dine_in', 'dine_in', 'takeaway', 'delivery'] as const);
    cases.push({ subtotal, discount, order_type, settings, percent_bp: discountPercentBp(subtotal, discount), out: calculateBill({ subtotal, discount, order_type, settings }) });
  }
  return { generatedFrom: 'packages/shared/src/bill.ts (do not edit)', cases };
}

const TEST_OUT = join(here, '..', 'jvm', 'src', 'test', 'resources');

/** Device codes from the Node server: the Kotlin host must make the same code from the same id. */
function licenseVectors() {
  const raw = ['linux:4c4c4544003510398052b4c04f4e5a32', 'android:9774d56d682e549c', 'win:3F2504E0-4F89-11D3-9A0C-0305E82C3301', '  Mixed Case Id  ', 'file:0b6f8d2e-5c1a-4e0f-9d7b-3a2c1e4f5a6b', ''];
  return { generatedFrom: 'packages/server-node/src/license.ts (do not edit)', device_codes: raw.map((r) => ({ raw: r, code: deviceCodeFrom(r) })) };
}

const files: Record<string, string> = {
  [join(OUT, 'contract.json')]: JSON.stringify(contract, null, 1) + '\n',
  [join(OUT, 'migrations.json')]: JSON.stringify(migrations, null, 1) + '\n',
  [join(TEST_OUT, 'bill-vectors.json')]: JSON.stringify(billVectors()) + '\n',
  [join(TEST_OUT, 'license-vectors.json')]: JSON.stringify(licenseVectors(), null, 1) + '\n',
};

let stale = 0;
for (const [path, text] of Object.entries(files)) {
  mkdirSync(dirname(path), { recursive: true });
  const name = path.split(/[\\/]/).pop();
  let old = '';
  try {
    old = readFileSync(path, 'utf8');
  } catch {
    /* new file */
  }
  if (old === text) continue;
  if (check) {
    console.error(`${name} is out of date: run npx tsx packages/android-host/scripts/export-resources.ts`);
    stale++;
  } else {
    writeFileSync(path, text);
    console.log(`wrote ${path}`);
  }
}
if (stale) process.exit(1);
if (check) console.log('android-host resources are up to date');
