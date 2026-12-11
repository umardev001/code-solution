/**
 * End-to-end browser check + screenshots (Playwright, Chromium).
 * Start a server with fresh demo data first:
 *   QRMENU_DATA_DIR=/tmp/qr npm run seed:demo && QRMENU_DATA_DIR=/tmp/qr PORT=8080 npm start
 * then: node scripts/e2e-screenshots.mjs docs/screenshots 2
 * It prints every console error and every request to another host (offline check).
 * Needs Playwright + Chromium installed globally (npm i -g playwright && npx playwright install chromium).
 */
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const BASE = process.env.QRMENU_URL ?? 'http://localhost:8080';
const OUT = process.argv[2] ?? 'docs/screenshots';
const scale = Number(process.argv[3] ?? 1);
import fs from 'node:fs';
fs.mkdirSync(OUT, { recursive: true });

const j = async (method, path, body, token) => {
  const r = await fetch(BASE + '/api/v1' + path, { method, headers: { 'content-type': 'application/json', 'x-device-id': 'e2escript0001', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(method + ' ' + path + ' ' + r.status + ' ' + t);
  return t ? JSON.parse(t) : null;
};
const staff = (await j('GET', '/auth/staff')).staff;
const login = async (role, pin) => (await j('POST', '/auth/login', { user_id: staff.find((s) => s.role === role).id, pin })).token;
const owner = await login('owner', '1234');
const tables = (await j('GET', '/admin/tables', undefined, owner)).tables;
const local = (u) => u.replace(/^https?:\/\/[^/]+/, BASE);
const menu = (await j('GET', '/public/menu')).items;

const problems = [];
const browser = await chromium.launch();
function watch(page, name) {
  page.on('console', (m) => m.type() === 'error' && problems.push(`[${name}] console: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`[${name}] pageerror: ${e.message}`));
  page.on('request', (r) => { if (!r.url().startsWith(BASE) && !r.url().startsWith(BASE.replace(/^http/, 'ws')) && !r.url().startsWith('data:')) problems.push(`[${name}] EXTERNAL request: ${r.url()}`); });
  page.on('requestfailed', (r) => problems.push(`[${name}] failed: ${r.url()} ${r.failure()?.errorText}`));
}

// ---- other tables order through the API so the kitchen has work ----
async function phoneOrder(label, lines, note) {
  const t = tables.find((x) => x.label === label);
  const joinRes = await j('POST', '/public/session/join', { table: label, qr_token: t.qr_token });
  return j('POST', '/public/orders', { items: lines, ...(note ? { note } : {}), client_order_id: 'e2e' + label + Date.now() }, joinRes.session_token);
}
const byName = (n) => menu.find((i) => i.name_en.toLowerCase().includes(n));
const tikka = byName('tikka'), karahi = byName('karahi'), burger = byName('burger'), pizza = byName('pizza'), drink = menu.find((i) => i.category_id === menu.at(-3).category_id) ;
console.log('items', menu.map((i) => i.name_en).join(' | '));

// ---- customer phone (table 3) ----
const phone = await browser.newContext({ ...devices['iPhone 13'], locale: 'en-US' });
const p = await phone.newPage();
watch(p, 'customer');
await p.goto(local(tables.find((x) => x.label === '3').menu_url));
await p.waitForSelector('text=Table');
await p.waitForTimeout(800);
await p.screenshot({ path: `${OUT}/customer-menu.png` });
// open pizza (variants) and add
await p.getByRole('button', { name: new RegExp(pizza.name_en) }).first().click();
await p.waitForSelector('text=Choose size');
await p.waitForTimeout(450);
await p.screenshot({ path: `${OUT}/customer-item.png` });
await p.getByRole('button', { name: /Add to order/ }).click();
await p.getByRole('button', { name: new RegExp(burger.name_en) }).first().click();
await p.getByRole('button', { name: /Add to order/ }).click();
await p.getByRole('button', { name: /View order/ }).click();
await p.waitForSelector('text=Your order');
await p.waitForTimeout(450);
await p.screenshot({ path: `${OUT}/customer-cart.png` });
await p.getByRole('button', { name: /Place order/ }).click();
await p.waitForSelector('[role=dialog] >> text=Order #');
await p.waitForTimeout(500);
await p.screenshot({ path: `${OUT}/customer-orders.png` });

// ---- more orders from other tables ----
await phoneOrder('1', [{ item_id: tikka.id, variant_id: tikka.variants[0]?.id ?? null, qty: 2 }, { item_id: drink.id, variant_id: drink.variants[0]?.id ?? null, qty: 2 }], 'Less spicy please');
await phoneOrder('5', [{ item_id: karahi.id, variant_id: karahi.variants[0]?.id ?? null, qty: 1, note: 'No green chilli' }]);
const o7 = await phoneOrder('7', [{ item_id: burger.id, variant_id: burger.variants[0]?.id ?? null, qty: 3 }]);
const kitchenTok = await login('kitchen', '5555');
await j('PATCH', `/orders/${o7.order.id}/status`, { status: 'preparing' }, kitchenTok);
const o2 = await phoneOrder('2', [{ item_id: pizza.id, variant_id: pizza.variants.at(-1).id, qty: 1 }]);
await j('PATCH', `/orders/${o2.order.id}/status`, { status: 'ready' }, kitchenTok);
await j('POST', '/public/calls', { type: 'water' }, (await j('POST', '/public/session/join', { table: '5', qr_token: tables.find((x) => x.label === '5').qr_token })).session_token);

// ---- kitchen: login through the UI ----
const tv = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: scale });
const k = await tv.newPage();
watch(k, 'kitchen');
await k.goto(BASE + '/kitchen');
await k.waitForURL(/login/);
await k.getByRole('button', { name: /^K Kitchen/ }).click();
for (const d of '5555') await k.getByRole('button', { name: d, exact: true }).click();
await k.getByRole('button', { name: 'ok' }).click();
await k.waitForURL(/kitchen/);
await k.waitForSelector('text=Start cooking');
await k.waitForTimeout(500);
// start cooking the oldest new order through the UI
await k.getByRole('button', { name: /Start cooking/ }).first().click();
await k.waitForTimeout(600);
await k.screenshot({ path: `${OUT}/kitchen-board.png` });
// live: a new order must appear without reload
const before = await k.locator('article').count();
await phoneOrder('6', [{ item_id: tikka.id, variant_id: tikka.variants[0]?.id ?? null, qty: 1 }]);
await k.waitForFunction((n) => document.querySelectorAll('article').length > n, before, { timeout: 3000 });
console.log('kitchen live update OK', before, '->', await k.locator('article').count());
await k.getByRole('button', { name: /Out of stock/ }).click();
await k.waitForTimeout(500);
await k.screenshot({ path: `${OUT}/kitchen-stock.png` });

// ---- waiter ----
const wctx = await browser.newContext({ ...devices['Pixel 7'] });
const w = await wctx.newPage();
watch(w, 'waiter');
await w.goto(BASE + '/login?next=/waiter');
await w.getByRole('button', { name: /Bilal/ }).click();
for (const d of '4444') await w.getByRole('button', { name: d, exact: true }).click();
await w.getByRole('button', { name: 'ok' }).click();
await w.waitForURL(/waiter/);
await w.waitForTimeout(800);
await w.screenshot({ path: `${OUT}/waiter-tables.png` });
await w.getByRole('button', { name: /Alerts/ }).click();
await w.waitForTimeout(300);
await w.screenshot({ path: `${OUT}/waiter-alerts.png` });
await w.getByRole('button', { name: /Mark served/ }).first().click();
await w.waitForTimeout(400);

// ---- admin ----
const pc = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: scale });
const a = await pc.newPage();
watch(a, 'admin');
await a.goto(BASE + '/login');
await a.getByRole('button', { name: /^O Owner/ }).click();
for (const d of '1234') await a.getByRole('button', { name: d, exact: true }).click();
await a.getByRole('button', { name: 'ok' }).click();
await a.waitForURL(/admin/);
await a.waitForTimeout(800);
await a.screenshot({ path: `${OUT}/admin-dashboard.png` });
await a.getByRole('link', { name: /^Menu$/ }).click();
await a.waitForTimeout(600);
await a.screenshot({ path: `${OUT}/admin-menu.png` });
await a.getByRole('button', { name: new RegExp(pizza.name_en) }).first().click();
await a.waitForTimeout(500);
await a.screenshot({ path: `${OUT}/admin-item.png` });
await a.keyboard.press('Escape');
await a.getByRole('link', { name: 'Tables & QR' }).click();
await a.waitForTimeout(500);
await a.screenshot({ path: `${OUT}/admin-tables.png` });
await a.getByRole('button', { name: /Print QR cards/ }).click();
await a.waitForSelector('svg');
await a.waitForTimeout(500);
await a.screenshot({ path: `${OUT}/admin-qr-cards.png` });
await a.emulateMedia({ media: 'print' });
await a.pdf({ path: `${OUT}/qr-cards.pdf`, format: 'A4' });
await a.emulateMedia({ media: 'screen' });
for (const [name, file] of [['Staff', 'admin-staff'], ['Settings', 'admin-settings'], ['System', 'admin-system']]) {
  await a.getByRole('link', { name: new RegExp('^' + name) }).click();
  await a.waitForTimeout(600);
  await a.screenshot({ path: `${OUT}/${file}.png`, fullPage: name === 'Settings' });
}

// ---- customer in Urdu ----
const p2 = await phone.newPage();
watch(p2, 'customer-ur');
await p2.goto(local(tables.find((x) => x.label === '4').menu_url));
await p2.waitForSelector('text=Table');
await p2.getByRole('button', { name: 'اردو' }).click();
await p2.waitForTimeout(1200);
await p2.screenshot({ path: `${OUT}/customer-menu-urdu.png` });
console.log('dir =', await p2.evaluate(() => document.documentElement.dir));

await browser.close();
console.log(problems.length ? 'PROBLEMS:\n' + problems.join('\n') : 'no console errors, no external requests');
