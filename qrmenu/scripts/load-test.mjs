#!/usr/bin/env node
/**
 * Load test (spec Section 15): "50 orders/hour for 4 hours (Version B: 200 phones simulated)".
 *
 * Plays a restaurant against a running QR Menu server, through the same API the phones and
 * staff screens use:
 *   - 200 phones (5 per table, 40 tables "LT-1".."LT-40"): scan the table QR (join), load the
 *     menu (ETag), keep a live WebSocket, place orders from the real menu (variants, add-ons)
 *   - staff screens on WebSockets: 3 kitchen, 4 waiter, 1 cashier
 *   - every order: kitchen accepts it (preparing), food is ready, the waiter serves it;
 *     when the table is done the cashier makes the bill and takes cash: the table is free
 *     again and new guests sit down
 *
 * Measured: order POST time, how long until each kitchen screen shows the order (and that it
 * arrives exactly once on every screen), status updates reaching every phone at the table,
 * errors, WebSocket drops, and at the end that every order and bill is on the server.
 *
 * Usage (Owner PIN needed; the server should be a test install, it creates 40 tables):
 *   node scripts/load-test.mjs --url http://127.0.0.1:8080 --pin 1234
 *   node scripts/load-test.mjs --url ... --pin ... --hours 4 --rate 50 --phones 200 --speed 60
 *   Version A (Android host): --phones 30 --per-table 2 (15 tables)
 * --speed 60 plays the 4 hours in 4 minutes (same number of orders, 60x faster).
 * Results: printed, and written as JSON to --out (default: load-test-result.json).
 */
import { writeFileSync } from 'node:fs';

// ---------- options ----------
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true']);
    return acc;
  }, []),
);
const BASE = (args.url ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
const API = `${BASE}/api/v1`;
const PIN = args.pin ?? '1234';
const HOURS = Number(args.hours ?? 4);
const RATE = Number(args.rate ?? 50); // orders per hour
const PHONES = Number(args.phones ?? 200);
// phones per table: 5 for Version B (200 phones, 40 tables); Version A gate: 30 phones on 15 tables = 2
const PER_TABLE = Math.max(1, Number(args['per-table'] ?? 5));
const TABLES = Math.ceil(PHONES / PER_TABLE);
const SPEED = Number(args.speed ?? 1);
const OUT = args.out ?? 'load-test-result.json';
const KITCHEN_SCREENS = 3;
const WAITER_SCREENS = 4;

/** simulated minutes -> real milliseconds */
const simMin = (m) => (m * 60_000) / SPEED;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// fixed-seed random numbers: the same day on every run
let seed = Number(args.seed ?? 20261211) >>> 0;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (list) => list[Math.floor(rnd() * list.length)];
const between = (a, b) => a + rnd() * (b - a);

// ---------- metrics ----------
const m = {
  orderPost: [],
  kitchenDelivery: [],
  phoneDelivery: [],
  menuLoad: [],
  errors: [],
  rateLimited: 0,
  wsDrops: 0,
  ordersPlaced: 0,
  ordersServed: 0,
  bills: 0,
  joins: 0,
  menu304: 0,
  menu200: 0,
  kitchenMissing: 0,
  kitchenDuplicate: 0,
  phoneExpected: 0,
  phoneReceived: 0,
};
const pct = (list, p) => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]);
};
const err = (what, detail) => {
  m.errors.push({ what, detail: String(detail).slice(0, 300), at: new Date().toISOString() });
  if (m.errors.length <= 20) console.warn(`  ! ${what}: ${String(detail).slice(0, 200)}`);
};

// ---------- HTTP ----------
async function call(method, path, { token, body, deviceId, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  if (deviceId) h['x-device-id'] = deviceId;
  if (body !== undefined) h['content-type'] = 'application/json';
  const res = await fetch(API + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json, headers: res.headers };
}
async function ok(method, path, opts, expect = [200, 201]) {
  const r = await call(method, path, opts);
  if (!expect.includes(r.status)) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  return r.body;
}

// ---------- WebSocket ----------
function openWs(query, onMessage) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws?${new URLSearchParams(query)}`);
    let opened = false;
    ws.addEventListener('open', () => {
      opened = true;
      resolve(ws);
    });
    ws.addEventListener('message', (e) => {
      try {
        onMessage(JSON.parse(String(e.data)));
      } catch {
        /* ignore */
      }
    });
    ws.addEventListener('close', () => {
      if (opened && !ws.__closing) m.wsDrops++;
    });
    ws.addEventListener('error', (e) => {
      if (!opened) reject(new Error('WebSocket failed: ' + (e.message ?? 'error')));
    });
  });
}
const closeWs = (ws) => {
  ws.__closing = true;
  ws.close();
};

// ---------- the restaurant ----------
const sent = new Map(); // order id -> { t0, table, seenBy:Set(kitchen screen index), statusSent:{status:time} }
/** kitchen events that came before the order's HTTP answer (the server tells the kitchen first) */
const early = new Map(); // order id -> [{ index, at, type }]
const tables = []; // { id, label, qr_token, state, phones[], wantOrders, orders[], sessionId, leaveAt }
let staffToken = '';
let menuItems = [];
let approvalMode = 'off';

async function setup() {
  const staff = await ok('GET', '/auth/staff');
  const owner = staff.staff.find((s) => s.role === 'owner');
  if (!owner) throw new Error('No Owner user on the server');
  staffToken = (await ok('POST', '/auth/login', { body: { user_id: owner.id, pin: PIN } })).token;

  const settings = await ok('GET', '/admin/settings', { token: staffToken });
  approvalMode = settings.settings?.order_approval ?? 'off';

  const existing = (await ok('GET', '/admin/tables', { token: staffToken })).tables;
  for (let i = 1; i <= TABLES; i++) {
    const label = `LT-${i}`;
    let t = existing.find((x) => x.label === label);
    if (!t) t = (await ok('POST', '/admin/tables', { token: staffToken, body: { label, area: 'Load test', seats: PER_TABLE } })).table;
    tables.push({ id: t.id, label, qr_token: t.qr_token, state: 'free', phones: [], wantOrders: 0, orders: [], sessionId: null, leaveAt: 0, busy: false });
  }

  const menu = await ok('GET', '/public/menu');
  menuItems = menu.items.filter((it) => it.available);
  if (!menuItems.length) throw new Error('The menu has no available items: add some first (or seed the demo menu)');
}

function kitchenSaw(s, index, at, type) {
  if (s.seenBy.has(index)) {
    if (type === 'order.created') m.kitchenDuplicate++;
    return;
  }
  s.seenBy.add(index);
  m.kitchenDelivery.push(at - s.t0);
}

function kitchenScreen(index) {
  return openWs({ token: staffToken, device_id: `load-kitchen-${index}` }, (msg) => {
    if (msg.type !== 'order.created' && !(msg.type === 'order.updated' && msg.data?.status === 'new')) return;
    if (msg.type === 'order.created' && msg.data?.status === 'pending_approval') return;
    const id = msg.data?.id;
    const s = sent.get(id);
    if (s) kitchenSaw(s, index, Date.now(), msg.type);
    else early.set(id, [...(early.get(id) ?? []), { index, at: Date.now(), type: msg.type }]);
  });
}

async function seat(table) {
  table.state = 'seated';
  table.orders = [];
  table.wantOrders = 1 + Math.floor(rnd() * 3); // 1 to 3 rounds
  table.leaveAt = 0;
  table.phones = [];
  for (let p = 0; p < PER_TABLE; p++) {
    const deviceId = `load-${table.label}-p${p}-${Date.now().toString(36)}`;
    const j = await ok('POST', '/public/session/join', { deviceId, body: { table: table.label, qr_token: table.qr_token } });
    m.joins++;
    const phone = { deviceId, token: j.session_token, etag: null, ws: null, lastOrder: 0 };
    await loadMenu(phone);
    table.phones.push(phone);
  }
}

async function loadMenu(phone) {
  const t0 = Date.now();
  const r = await call('GET', '/public/menu', { deviceId: phone.deviceId, headers: phone.etag ? { 'if-none-match': phone.etag } : {} });
  m.menuLoad.push(Date.now() - t0);
  if (r.status === 304) m.menu304++;
  else if (r.status === 200) {
    m.menu200++;
    phone.etag = r.headers.get('etag');
  } else err('menu', `${r.status}`);
}

async function connectPhones(table) {
  for (const phone of table.phones) {
    if (phone.ws) continue;
    phone.ws = await openWs({ session_token: phone.token, device_id: phone.deviceId }, (msg) => {
      if (msg.type !== 'order.updated') return;
      const s = sent.get(msg.data?.id);
      const at = s?.statusSent[msg.data.status];
      if (s && at) {
        m.phoneReceived++;
        m.phoneDelivery.push(Date.now() - at);
      }
    });
  }
}

function orderLines() {
  const lines = [];
  const n = 1 + Math.floor(rnd() * 4);
  for (let i = 0; i < n; i++) {
    const it = pick(menuItems);
    const line = { item_id: it.id, qty: 1 + Math.floor(rnd() * 3) };
    if (it.variants.length) line.variant_id = pick(it.variants).id;
    const addons = it.addons.filter((a) => a.available);
    if (addons.length && rnd() < 0.3) line.addons = [{ addon_id: pick(addons).id, qty: 1 }];
    lines.push(line);
  }
  return lines;
}

/** returns true when the order went in; false when the table must wait (server order-rate limit) */
async function placeOrder(table) {
  const phone = pick(table.phones);
  {
    const t0 = Date.now();
    const r = await call('POST', '/public/orders', {
      token: phone.token,
      deviceId: phone.deviceId,
      body: { items: orderLines(), client_order_id: `load-${t0.toString(36)}-${Math.floor(rnd() * 1e9).toString(36)}` },
    });
    if (r.status === 429) {
      // the server allows one order per table every few seconds (real time): at --speed 60
      // the same table comes back too soon, so another table orders instead
      m.rateLimited++;
      table.notBefore = Date.now() + (r.body?.error?.details?.retry_after_ms ?? 30_000);
      return false;
    }
    if (r.status !== 201) {
      err('order', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      return true;
    }
    m.orderPost.push(Date.now() - t0);
    m.ordersPlaced++;
    phone.lastOrder = Date.now();
    const order = r.body.order;
    const s = { t0, table: table.label, seenBy: new Set(), statusSent: {} };
    sent.set(order.id, s);
    for (const e of early.get(order.id) ?? []) kitchenSaw(s, e.index, e.at, e.type);
    early.delete(order.id);
    table.orders.push(order.id);
    table.sessionId = r.body.session_id;
    // the session can change with the first order: every phone at the table uses the new token
    if (r.body.session_token !== phone.token) {
      for (const p of table.phones) {
        if (p !== phone) {
          const j = await ok('POST', '/public/session/join', { deviceId: p.deviceId, body: { table: table.label, qr_token: table.qr_token } });
          p.token = j.session_token;
          if (p.ws) {
            closeWs(p.ws);
            p.ws = null;
          }
        }
      }
      phone.token = r.body.session_token;
      if (phone.ws) {
        closeWs(phone.ws);
        phone.ws = null;
      }
    }
    await connectPhones(table);
    if (order.status === 'pending_approval') {
      await sleep(simMin(between(0.5, 2)));
      await ok('POST', `/orders/${order.id}/approve`, { token: staffToken });
    }
    void kitchenFlow(table, order.id);
    return true;
  }
}

async function setStatus(table, id, status) {
  const s = sent.get(id);
  s.statusSent[status] = Date.now();
  m.phoneExpected += table.phones.filter((p) => p.ws).length;
  await ok('PATCH', `/orders/${id}/status`, { token: staffToken, body: { status } });
}

async function kitchenFlow(table, id) {
  try {
    await sleep(simMin(between(1, 4)));
    await setStatus(table, id, 'preparing');
    await sleep(simMin(between(8, 18)));
    await setStatus(table, id, 'ready');
    await sleep(simMin(between(1, 3)));
    await setStatus(table, id, 'served');
    m.ordersServed++;
  } catch (e) {
    err('kitchen flow', e.message);
  }
}

async function settle(table) {
  table.busy = true;
  try {
    const b = await ok('POST', `/sessions/${table.sessionId}/bill`, { token: staffToken, body: { print: false } });
    const p = await ok('POST', `/bills/${b.bill.id}/payments`, { token: staffToken, body: { method: 'cash', amount: b.bill.total } });
    if (!p.completed) throw new Error('payment did not complete the bill');
    m.bills++;
    table.billIds = [...(table.billIds ?? []), b.bill.id];
    for (const phone of table.phones) if (phone.ws) closeWs(phone.ws);
    table.phones = [];
    table.state = 'free';
    table.sessionId = null;
  } catch (e) {
    err('bill', e.message);
  } finally {
    table.busy = false;
  }
}

/** every simulated minute: tables that are done pay, phones look at the menu now and then */
async function tick() {
  for (const t of tables) {
    if (t.state !== 'seated' || t.busy) continue;
    const allServed = t.orders.length > 0 && t.orders.every((id) => sent.get(id)?.statusSent.served);
    if (t.orders.length >= t.wantOrders && allServed) {
      if (!t.leaveAt) t.leaveAt = Date.now() + simMin(between(5, 15));
      else if (Date.now() >= t.leaveAt) void settle(t);
    }
    if (rnd() < 0.2 && t.phones.length) void loadMenu(pick(t.phones)).catch((e) => err('menu', e.message));
  }
}

async function main() {
  const total = Math.round(RATE * HOURS);
  console.log(`Load test: ${total} orders in ${HOURS} h (${RATE}/h), ${PHONES} phones on ${TABLES} tables, speed x${SPEED} (about ${Math.round((HOURS * 60) / SPEED)} min)`);
  console.log(`Server: ${BASE}`);
  const started = Date.now();
  await setup();
  const screens = [];
  for (let i = 0; i < KITCHEN_SCREENS; i++) screens.push(await kitchenScreen(i));
  for (let i = 0; i < WAITER_SCREENS; i++) screens.push(await openWs({ token: staffToken, device_id: `load-waiter-${i}` }, () => {}));
  screens.push(await openWs({ token: staffToken, device_id: 'load-cashier' }, () => {}));

  // all 200 phones are on the WiFi with the menu open (the busiest moment of a day)
  console.log(`Seating all ${TABLES} tables (${PHONES} phones join, load the menu, connect)...`);
  const t0 = Date.now();
  for (const t of tables) await seat(t);
  for (const t of tables) await connectPhones(t);
  console.log(`  ${PHONES} phones ready in ${Date.now() - t0} ms`);

  const ticker = setInterval(() => void tick(), simMin(1));
  const interval = simMin(60 / RATE);
  let lastReport = Date.now();
  for (let n = 0; n < total; n++) {
    await sleep(interval * between(0.6, 1.4));
    let placed = false;
    // Every table can be busy eating or waiting for its food (real speed: many minutes). That is the
    // simulated restaurant being full, not a server fault: wait for a table (up to 30 simulated
    // minutes) instead of dropping the order.
    const giveUp = Date.now() + simMin(30) + 10_000;
    let waited = false;
    while (!placed && Date.now() < giveUp) {
      let table = tables.filter((t) => t.state === 'seated' && !t.busy && t.orders.length < t.wantOrders && (t.notBefore ?? 0) <= Date.now());
      if (!table.length) {
        const free = tables.filter((t) => t.state === 'free');
        if (!free.length) {
          if (!waited) m.capacityWaits = (m.capacityWaits ?? 0) + 1;
          waited = true;
          await sleep(Math.max(1000, simMin(0.25))); // every table is busy: wait for one to pay
          continue;
        }
        const t = pick(free);
        await seat(t);
        table = [t];
      }
      placed = await placeOrder(pick(table));
    }
    if (!placed) err('capacity', 'no table could order for 30 minutes (all busy or waiting)');
    if (Date.now() - lastReport > 10_000) {
      lastReport = Date.now();
      console.log(`  ${m.ordersPlaced}/${total} orders, ${m.ordersServed} served, ${m.bills} bills, ${m.errors.length} errors, kitchen p95 ${pct(m.kitchenDelivery, 95)} ms`);
    }
  }
  // let the last orders go through the kitchen and the tables pay (no more rounds)
  console.log('All orders placed; finishing the kitchen and the bills...');
  for (const t of tables) if (t.state === 'seated') t.wantOrders = t.orders.length;
  const deadline = Date.now() + simMin(40) + 30_000;
  while (Date.now() < deadline && tables.some((t) => t.state === 'seated' && t.orders.length)) await sleep(Math.max(200, simMin(1)));
  clearInterval(ticker);

  // ---------- check: everything is on the server ----------
  for (const [id, s] of sent) {
    if (s.seenBy.size < KITCHEN_SCREENS) m.kitchenMissing += KITCHEN_SCREENS - s.seenBy.size;
  }
  const serverOrders = (await ok('GET', '/orders?day=all', { token: staffToken })).orders;
  const byId = new Map(serverOrders.map((o) => [o.id, o]));
  const missingOnServer = [...sent.keys()].filter((id) => !byId.has(id)).length;
  const notServed = [...sent.keys()].filter((id) => byId.get(id)?.status !== 'served').length;
  let billsNotPaid = 0;
  for (const t of tables) {
    for (const id of t.billIds ?? []) {
      const b = await ok('GET', `/bills/${id}`, { token: staffToken });
      if (b.bill.status !== 'paid') billsNotPaid++;
    }
  }
  for (const s of screens) closeWs(s);
  for (const t of tables) for (const p of t.phones) if (p.ws) closeWs(p.ws);

  const result = {
    server: BASE,
    finished_at: new Date().toISOString(),
    plan: { hours: HOURS, rate_per_hour: RATE, phones: PHONES, tables: TABLES, speed: SPEED, kitchen_screens: KITCHEN_SCREENS, waiter_screens: WAITER_SCREENS },
    real_minutes: Math.round((Date.now() - started) / 600) / 100,
    orders: { placed: m.ordersPlaced, served: m.ordersServed, missing_on_server: missingOnServer, not_served: notServed, rate_limited_retries: m.rateLimited },
    bills: { paid: m.bills, not_paid: billsNotPaid },
    phones: { joins: m.joins, menu_200: m.menu200, menu_304: m.menu304, status_updates_expected: m.phoneExpected, status_updates_received: m.phoneReceived },
    kitchen: { deliveries: m.kitchenDelivery.length, missing: m.kitchenMissing, duplicates: m.kitchenDuplicate },
    ms: {
      order_post: { p50: pct(m.orderPost, 50), p95: pct(m.orderPost, 95), p99: pct(m.orderPost, 99), max: pct(m.orderPost, 100) },
      order_to_kitchen_screen: { p50: pct(m.kitchenDelivery, 50), p95: pct(m.kitchenDelivery, 95), p99: pct(m.kitchenDelivery, 99), max: pct(m.kitchenDelivery, 100) },
      status_to_phone: { p50: pct(m.phoneDelivery, 50), p95: pct(m.phoneDelivery, 95), max: pct(m.phoneDelivery, 100) },
      menu_load: { p50: pct(m.menuLoad, 50), p95: pct(m.menuLoad, 95), max: pct(m.menuLoad, 100) },
    },
    websocket_drops: m.wsDrops,
    /** times the simulated restaurant was full and the next order waited for a table (not an error) */
    full_restaurant_waits: m.capacityWaits ?? 0,
    errors: m.errors.length,
    error_samples: m.errors.slice(0, 20),
  };
  result.pass =
    result.errors === 0 &&
    missingOnServer === 0 &&
    notServed === 0 &&
    billsNotPaid === 0 &&
    m.kitchenMissing === 0 &&
    m.kitchenDuplicate === 0 &&
    m.phoneReceived === m.phoneExpected &&
    m.wsDrops === 0 &&
    (result.ms.order_to_kitchen_screen.p95 ?? 0) < 1000;
  writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
  console.log(result.pass ? '\nPASS' : '\nFAIL');
  process.exit(result.pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
