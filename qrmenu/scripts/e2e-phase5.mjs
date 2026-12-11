/**
 * Phase 5 browser check + screenshots (Playwright, Chromium): table transfer / merge, takeaway and
 * delivery tickets, item-level kitchen display with stations, the customer's running bill, the new
 * reports, the audit log and the license page.
 * Start a server with fresh demo data first:
 *   QRMENU_DATA_DIR=/tmp/qr5 npm run seed:demo && QRMENU_DATA_DIR=/tmp/qr5 PORT=8085 npm start
 * then: QRMENU_URL=http://localhost:8085 node scripts/e2e-phase5.mjs docs/screenshots 2
 * Exits with 1 on a console error, a page error or a request that leaves the LAN server.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const BASE = process.env.QRMENU_URL ?? 'http://localhost:8085';
const OUT = process.argv[2] ?? 'docs/screenshots';
const scale = Number(process.argv[3] ?? 1);
fs.mkdirSync(OUT, { recursive: true });

const j = async (method, path, body, token) => {
  const r = await fetch(BASE + '/api/v1' + path, { method, headers: { 'content-type': 'application/json', 'x-device-id': 'e2ephase5001', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(method + ' ' + path + ' ' + r.status + ' ' + t);
  return t ? JSON.parse(t) : null;
};
const staff = (await j('GET', '/auth/staff')).staff;
const login = async (role, pin) => (await j('POST', '/auth/login', { user_id: staff.find((s) => s.role === role).id, pin })).token;
const owner = await login('owner', '1234');
const tables = (await j('GET', '/admin/tables', undefined, owner)).tables;
const local = (u) => u.replace(/^https?:\/\/[^/]+/, BASE);
const pub = await j('GET', '/public/menu');
const item = (n) => pub.items.find((i) => i.name_en.toLowerCase().includes(n));
const ln = (it, qty = 1) => ({ item_id: it.id, variant_id: it.variants[0]?.id ?? null, qty });

const problems = [];
const browser = await chromium.launch();
function watch(page, name) {
  page.on('console', (m) => m.type() === 'error' && problems.push(`[${name}] console: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`[${name}] pageerror: ${e.message}`));
  page.on('request', (r) => {
    const u = r.url();
    if (!u.startsWith(BASE) && !u.startsWith(BASE.replace(/^http/, 'ws')) && !u.startsWith('data:') && !u.startsWith('blob:')) problems.push(`[${name}] EXTERNAL request: ${u}`);
  });
}
async function uiLogin(page, who, pin, next) {
  await page.goto(`${BASE}/login?next=${next}`);
  await page.getByRole('button', { name: who }).first().click();
  for (const d of pin) await page.getByRole('button', { name: d, exact: true }).click();
  await page.getByRole('button', { name: 'ok' }).click();
  await page.waitForURL(new RegExp(next.replace('/', '\\/')));
  await page.waitForTimeout(700);
}
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png` });

// ---- stations on the categories (admin API) ----
const cats = (await j('GET', '/admin/categories', undefined, owner)).categories;
for (const [name, station] of [['BBQ', 'Grill'], ['Karahi', 'Grill'], ['Drinks', 'Drinks'], ['Burgers', 'Fry'], ['Pizza', 'Oven']]) {
  await j('PATCH', `/admin/categories/${cats.find((c) => c.name_en === name).id}`, { station }, owner);
}

// ---- phone orders: tables 1, 2 and 5 ----
async function phoneOrder(label, lines) {
  const t = tables.find((x) => x.label === label);
  const joined = await j('POST', '/public/session/join', { table: label, qr_token: t.qr_token });
  return j('POST', '/public/orders', { items: lines, client_order_id: `p5${label}${Date.now()}` }, joined.session_token);
}
await phoneOrder('1', [ln(item('tikka'), 2), ln(item('margarita'), 2), ln(item('naan') ?? item('kheer'))]);
await phoneOrder('2', [ln(item('karahi')), ln(item('soft drink'), 3)]);
await phoneOrder('5', [ln(item('zinger'), 2), ln(item('chai'), 2)]);

// ---- customer phone on table 1: running bill ----
const phone = await browser.newContext({ ...devices['iPhone 13'], locale: 'en-US' });
const p = await phone.newPage();
watch(p, 'customer');
await p.goto(local(tables.find((x) => x.label === '1').menu_url));
await p.waitForSelector('text=Table');
await p.waitForTimeout(600);

// ---- kitchen: item ticks + station filter ----
const tv = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: scale });
const k = await tv.newPage();
watch(k, 'kitchen');
await uiLogin(k, /^K Kitchen/, '5555', '/kitchen');
await k.waitForSelector('article');
// tick the drinks of table 1 ready, one by one
const card1 = k.locator('article', { hasText: 'Table 1' }).first();
await card1.getByText(/Mint Margarita/).click();
await k.waitForTimeout(500);
await shot(k, 'p5-kitchen-item-ticks');
await k.getByRole('combobox', { name: 'Station' }).selectOption('Grill');
await k.waitForTimeout(500);
await shot(k, 'p5-kitchen-station-grill');
await k.getByRole('combobox', { name: 'Station' }).selectOption('');

// ---- waiter: transfer table 2 to table 7, then merge table 5 into table 1 ----
const wctx = await browser.newContext({ ...devices['Pixel 7'] });
const w = await wctx.newPage();
watch(w, 'waiter');
await uiLogin(w, /Bilal/, '4444', '/waiter');
await w.getByRole('button', { name: /^2/ }).first().click();
await w.getByRole('button', { name: /Move to table/ }).click();
await w.waitForTimeout(400);
await shot(w, 'p5-waiter-transfer');
await w.getByRole('button', { name: 'Table 7', exact: true }).click();
await w.waitForSelector('text=Table 2 moved to 7');
await w.waitForTimeout(500);
// the customer phone of table 2 would now show table 7 (contract tests check the token follows)
await w.getByRole('button', { name: 'Close' }).first().click().catch(() => undefined);
await w.keyboard.press('Escape');
await w.waitForTimeout(300);
await w.getByRole('button', { name: /^5/ }).first().click();
await w.getByRole('button', { name: /Join tables/ }).click();
await w.waitForTimeout(400);
await shot(w, 'p5-waiter-merge');
await w.getByRole('button', { name: 'Table 1', exact: true }).click();
await w.waitForSelector('text=Table 5 joined into 1');
await w.waitForTimeout(600);
await shot(w, 'p5-waiter-merged');

// ---- customer: bill of table 1 now has table 5's food too ----
await p.getByRole('button', { name: /My orders|Orders/ }).first().click();
await p.getByRole('button', { name: /See bill/ }).click();
await p.waitForSelector('text=Running bill');
await p.waitForTimeout(400);
await shot(p, 'p5-customer-bill');

// ---- cashier: takeaway + delivery tickets ----
const cctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: scale });
const c = await cctx.newPage();
watch(c, 'cashier');
await uiLogin(c, /Sana/, '3333', '/cashier');
await c.getByRole('button', { name: /Takeaway/ }).first().click();
await c.waitForTimeout(400);
await c.getByRole('button', { name: /New takeaway/ }).click();
await c.waitForSelector('text=Zinger');
await c.getByRole('button', { name: /Zinger Burger/ }).first().click();
await c.getByRole('button', { name: /Add to order/ }).click();
await c.getByRole('textbox', { name: 'Name' }).fill('Hamza');
await c.getByRole('textbox', { name: 'Phone' }).fill('0300 1234567');
await shot(c, 'p5-cashier-new-takeaway');
await c.getByRole('button', { name: /Send/ }).click();
await c.waitForSelector('text=Order sent');
await c.getByRole('button', { name: /New delivery/ }).click();
await c.waitForSelector('text=Chicken Karahi');
await c.getByRole('button', { name: /Chicken Karahi/ }).first().click();
await c.getByRole('button', { name: /Add to order/ }).click();
await c.getByRole('textbox', { name: 'Name' }).fill('Ayesha');
await c.getByRole('textbox', { name: 'Phone' }).fill('0321 7654321');
await c.getByRole('textbox', { name: 'Delivery address' }).fill('House 12, Street 4, Gulberg');
await c.getByRole('button', { name: /Send/ }).click();
await c.waitForSelector('text=Order sent');
await c.waitForTimeout(800);
await shot(c, 'p5-cashier-tickets');

// ---- admin: reports, audit log, license ----
const pc = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: scale });
const a = await pc.newPage();
watch(a, 'admin');
await uiLogin(a, /^O Owner/, '1234', '/admin');
// a cancelled item, so the cancellations report and audit log have lines
const mgr = await login('manager', '2222');
const open = (await j('GET', '/orders?status=new,preparing&limit=50', undefined, mgr)).orders.find((o) => o.items.filter((x) => !x.cancelled).length > 1);
if (open) await j('POST', `/orders/${open.id}/items/${open.items.at(-1).id}/cancel`, { reason: 'Customer changed mind' }, mgr);
await a.getByRole('link', { name: /^Reports$/ }).click();
await a.getByRole('button', { name: 'By hour' }).click();
await a.waitForTimeout(700);
await shot(a, 'p5-report-hourly');
await a.getByRole('button', { name: 'Staff', exact: true }).click();
await a.waitForTimeout(700);
await shot(a, 'p5-report-staff');
await a.getByRole('button', { name: 'Cancellations' }).click();
await a.waitForTimeout(700);
await shot(a, 'p5-report-cancellations');
await a.getByRole('link', { name: /Audit log/ }).click();
await a.waitForTimeout(800);
await shot(a, 'p5-audit-log');
await a.getByRole('link', { name: /^License$/ }).click();
await a.waitForSelector('text=Device code');
await a.waitForTimeout(400);
await shot(a, 'p5-license');

// Urdu (RTL) license page
await a.evaluate(() => localStorage.setItem('qrmenu.lang', 'ur'));
await a.reload();
await a.waitForTimeout(900);
await shot(a, 'p5-license-ur');

await browser.close();
if (problems.length) {
  console.log('PROBLEMS:\n' + problems.join('\n'));
  process.exit(1);
}
console.log('Phase 5 browser check OK; screenshots in', OUT);
