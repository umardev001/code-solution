/**
 * Phase 2 browser check + screenshots: cashier billing, discounts with owner PIN, cash with change,
 * split payment, print queue with a printer that is off, slip previews (58 / 80 mm, Urdu),
 * Day close (Z-report), admin Printers and Reports.
 * Two fake LAN printers run inside this script (ports 9101 kitchen, 9102 counter); the "Bar"
 * printer points at a port nobody listens on, so its slips wait in the queue and the alert shows.
 *
 * Start a server with fresh demo data first:
 *   QRMENU_DATA_DIR=/tmp/qr npm run seed:demo && QRMENU_DATA_DIR=/tmp/qr PORT=8080 npm start
 * then: node scripts/e2e-cashier.mjs docs/screenshots 2
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = process.env.QRMENU_URL ?? 'http://localhost:8080';
const OUT = process.argv[2] ?? 'docs/screenshots';
const scale = Number(process.argv[3] ?? 1);
fs.mkdirSync(OUT, { recursive: true });

// ---------- fake printers ----------
const received = { kitchen: [], counter: [] };
const sink = (port, name) =>
  new Promise((resolve) => {
    const srv = net.createServer((s) => {
      const chunks = [];
      s.on('data', (d) => chunks.push(d));
      s.on('end', () => {
        received[name].push(Buffer.concat(chunks));
        s.end();
      });
      s.on('error', () => undefined);
    });
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
const sinks = [await sink(9101, 'kitchen'), await sink(9102, 'counter')];

// ---------- API helpers ----------
const j = async (method, path, body, token, device = 'e2ecashier001') => {
  const r = await fetch(BASE + '/api/v1' + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-device-id': device, ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error(method + ' ' + path + ' ' + r.status + ' ' + t);
  return t ? JSON.parse(t) : null;
};
const staff = (await j('GET', '/auth/staff')).staff;
const login = async (role, pin) => (await j('POST', '/auth/login', { user_id: staff.find((s) => s.role === role).id, pin })).token;
const [owner, cashier, waiter, kitchen] = [await login('owner', '1234'), await login('cashier', '3333'), await login('waiter', '4444'), await login('kitchen', '5555')];
const tables = (await j('GET', '/admin/tables', undefined, owner)).tables;
const cats = (await j('GET', '/admin/categories', undefined, owner)).categories;
const menu = (await j('GET', '/public/menu')).items;
const item = (n) => menu.find((i) => i.name_en.toLowerCase().includes(n));
const table = (l) => tables.find((x) => x.label === l);

// ---------- setup: printers, routing, settings ----------
await j('PUT', '/admin/settings', { service_charge_bp: 500, rounding: 500, slip_lang: 'both', address: 'MM Alam Road, Lahore', phone: '0300-1234567', bill_footer: 'Phir tashreef layein!' }, owner);
const kp = (await j('POST', '/admin/printers', { name: 'Kitchen', connection: 'lan', address: '127.0.0.1:9101', paper_width: 80, use_for: 'kitchen' }, owner)).printer;
const bar = (await j('POST', '/admin/printers', { name: 'Bar', connection: 'lan', address: '127.0.0.1:9109', paper_width: 58, use_for: 'bar' }, owner)).printer;
const counter = (await j('POST', '/admin/printers', { name: 'Counter', connection: 'lan', address: '127.0.0.1:9102', paper_width: 80, use_for: 'bill', open_drawer: true }, owner)).printer;
const drinks = cats.find((c) => /drink|beverage/i.test(c.name_en));
if (drinks) await j('PATCH', `/admin/categories/${drinks.id}`, { printer_id: bar.id }, owner);
void kp;

// ---------- orders ----------
const serve = async (o) => {
  await j('PATCH', `/orders/${o.id}/status`, { status: 'ready' }, kitchen);
  await j('PATCH', `/orders/${o.id}/status`, { status: 'served' }, waiter);
};
const tikka = item('tikka'), karahi = item('chicken karahi'), drink = item('mint'), kheer = item('kheer'), burger = item('zinger'), chai = item('chai');
const o1 = (await j('POST', '/orders', { table_id: table('1').id, items: [{ item_id: tikka.id, qty: 2 }, { item_id: karahi.id, qty: 1, variant_id: karahi.variants[1].id }, { item_id: drink.id, qty: 2, note: 'kam barf' }], note: 'Jaldi please' }, waiter)).order;
await serve(o1);
// table 2 orders from a phone, then adds a second round (ADD-ON slip)
const join2 = await j('POST', '/public/session/join', { table: '2', qr_token: table('2').qr_token });
const p2a = await j('POST', '/public/orders', { items: [{ item_id: burger.id, qty: 3, addons: [{ addon_id: burger.addons[0].id, qty: 1 }] }, { item_id: chai.id, qty: 3 }] }, join2.session_token);
// (second round through the waiter: a table may order from phones only every 20 seconds)
const p2b = { order: (await j('POST', '/orders', { table_id: table('2').id, items: [{ item_id: kheer.id, qty: 3, note: 'کم میٹھا' }] }, waiter)).order };
await serve({ id: p2a.order.id });
// table 5: still cooking (blocks Day close until it is paid)
const o5 = (await j('POST', '/orders', { table_id: table('5').id, items: [{ item_id: item('seekh').id, qty: 2 }, { item_id: chai.id, qty: 2 }] }, waiter)).order;
await new Promise((r) => setTimeout(r, 2500)); // kitchen slips print

// ---------- browser ----------
const problems = [];
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: scale });
const page = await ctx.newPage();
page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
page.on('request', (r) => {
  if (!r.url().startsWith(BASE) && !r.url().startsWith(BASE.replace(/^http/, 'ws')) && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) problems.push(`EXTERNAL request: ${r.url()}`);
});
const shot = (name, full = false) => page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });

await page.goto(BASE + '/login');
await page.getByRole('button', { name: /Sana/ }).click();
for (const d of '3333') await page.getByRole('button', { name: d, exact: true }).click();
await page.getByRole('button', { name: 'ok' }).click();
await page.waitForURL(/cashier/);
await page.getByRole('button', { name: 'Table 1', exact: true }).waitFor();
await page.waitForTimeout(1200);

// table 1: 10% discount (within the cashier limit), print, cash with change
await page.getByRole('button', { name: 'Table 1', exact: true }).click();
await page.getByText('Subtotal').waitFor();
await page.getByLabel('Discount', { exact: true }).fill('10');
await page.getByLabel('Reason for the discount').fill('Regular customer');
await page.waitForTimeout(700);
await shot('cashier-bill-discount');
await page.getByRole('button', { name: 'Print bill' }).click();
await page.getByText(/Bill #1/).first().waitFor();
await page.waitForTimeout(600);
const bill1 = (await j('GET', '/bills?limit=5', undefined, cashier)).bills[0];
const note = Math.ceil(bill1.total / 500000) * 5000;
await page.getByLabel('Cash received').fill(String(note));
await page.getByText('Change to give back').scrollIntoViewIfNeeded();
await page.waitForTimeout(400);
await shot('cashier-payment-change');
await page.getByRole('button', { name: /^Receive/ }).click();
await page.getByText('Choose a table to see its bill').waitFor();

// table 2: 30% needs the owner's PIN; split cash + card
await page.getByRole('button', { name: 'Table 2', exact: true }).click();
await page.getByText('Subtotal').waitFor();
await page.getByLabel('Discount', { exact: true }).fill('30');
await page.getByLabel('Reason for the discount').fill('Owner guest');
await page.waitForTimeout(700);
await page.getByLabel('Approved by').selectOption({ label: 'Owner (Owner)' });
await page.getByLabel('Their PIN').fill('1234');
await shot('cashier-discount-approval');
await page.getByRole('button', { name: 'Print bill' }).click();
await page.getByText(/Bill #2/).first().waitFor();
await page.waitForTimeout(500);
const bill2 = (await j('GET', '/bills?limit=5', undefined, cashier)).bills.find((b) => b.bill_no === 2);
const half = Math.floor(bill2.total / 2 / 10000) * 100;
await page.getByLabel('Amount', { exact: true }).fill(String(half));
await page.getByRole('button', { name: /^Receive/ }).click();
await page.getByText('Part paid').waitFor();
await page.getByRole('button', { name: 'Card', exact: true }).click();
await page.getByLabel(/Reference/).fill('4821');
await page.waitForTimeout(300);
await shot('cashier-split-payment');
await page.getByRole('button', { name: /^Receive/ }).click();
await page.getByText(/Free the table when the food is served/).waitFor();
await serve({ id: p2b.order.id });
await page.waitForTimeout(800);
await page.getByRole('button', { name: 'Free the table' }).click();
await page.waitForTimeout(800);

// table 5 still open: overview with the bar printer alert
await page.getByRole('button', { name: 'Table 5', exact: true }).click();
await page.getByText('Subtotal').waitFor();
await page.waitForTimeout(800);
await shot('cashier-tables');

// print queue + slip preview
await page.getByRole('button', { name: 'Print queue' }).click();
await page.getByText('Printed').first().waitFor();
await page.waitForTimeout(600);
await shot('cashier-print-queue');
await page.getByRole('row', { name: /Bill #1/ }).first().getByRole('button', { name: 'Preview' }).click();
await page.locator('img[alt^="Bill"]').waitFor();
await page.waitForTimeout(500);
await shot('cashier-slip-preview');
await page.keyboard.press('Escape');

// slips as the printer gets them (PNG preview of the exact raster)
const jobs = (await j('GET', '/print-jobs?limit=100', undefined, cashier)).jobs;
const savePreview = async (job, file) => {
  const r = await fetch(`${BASE}/api/v1/print-jobs/${job.id}/preview`, { headers: { authorization: 'Bearer ' + cashier } });
  fs.writeFileSync(`${OUT}/${file}.png`, Buffer.from(await r.arrayBuffer()));
};
await savePreview(jobs.find((x) => x.kind === 'bill' && x.title.includes('#1')), 'slip-bill-80mm');
await savePreview(jobs.find((x) => x.kind === 'kot' && x.printer_id === kp.id && x.ref_id === o1.id), 'slip-kot-80mm');
const addon = jobs.find((x) => x.kind === 'kot' && x.ref_id === p2b.order.id);
if (addon) await savePreview(addon, 'slip-kot-addon');
await savePreview(jobs.find((x) => x.kind === 'kot' && x.printer_id === bar.id), 'slip-bar-58mm');
await j('PATCH', `/admin/printers/${counter.id}`, { paper_width: 58 }, owner);
const reprint = await j('POST', `/bills/${bill2.id}/print`, {}, cashier);
await savePreview(reprint.print_job, 'slip-bill-58mm-copy');
await j('PATCH', `/admin/printers/${counter.id}`, { paper_width: 80 }, owner);

// bills list
await page.getByRole('button', { name: 'Bills', exact: true }).click();
await page.getByText('Paid').first().waitFor();
await page.waitForTimeout(400);
await shot('cashier-bills');

// Urdu cashier screen
await page.getByRole('button', { name: 'Billing', exact: true }).click();
await page.getByRole('button', { name: 'Table 5', exact: true }).click();
await page.getByRole('button', { name: 'اردو' }).click();
await page.waitForTimeout(800);
await shot('cashier-urdu');
await page.getByRole('button', { name: 'English' }).click();
await page.waitForTimeout(300);

// Day close: blocked by table 5, then pay it and close
await page.getByRole('button', { name: /Day & report/ }).click();
await page.getByText('Net sales').first().waitFor();
await page.waitForTimeout(800);
await shot('cashier-day', true);
await page.getByRole('button', { name: 'Close day' }).click();
await page.getByLabel('Cash counted in the drawer').fill('100');
await page.getByRole('dialog').getByRole('button', { name: 'Close day' }).click();
await page.getByText(/still have open bills/).waitFor();
await shot('cashier-day-close-blocked');
await page.keyboard.press('Escape');
await serve(o5);
const b5 = (await j('POST', `/sessions/${o5.session_id}/bill`, { print: false }, cashier)).bill;
await j('POST', `/bills/${b5.id}/payments`, { method: 'jazzcash', amount: b5.total, reference: 'JC-99812' }, cashier);
const day = (await j('GET', '/days/current', undefined, cashier)).day;
await page.getByRole('button', { name: 'Close day' }).click();
await page.getByLabel('Cash counted in the drawer').fill(String((day.totals.cash_expected - 5000) / 100));
await page.waitForTimeout(300);
await shot('cashier-day-close');
await page.getByRole('dialog').getByRole('button', { name: 'Close day' }).click();
await page.getByText('Day close (Z-report)').first().waitFor();
await page.waitForTimeout(600);
await shot('cashier-z-report');

// admin: printers + reports (owner)
const a = await ctx.newPage();
a.on('pageerror', (e) => problems.push(`admin pageerror: ${e.message}`));
await a.goto(BASE + '/login');
await a.getByRole('button', { name: /^O Owner/ }).click();
for (const d of '1234') await a.getByRole('button', { name: d, exact: true }).click();
await a.getByRole('button', { name: 'ok' }).click();
await a.waitForURL(/admin/);
await a.getByRole('link', { name: 'Printers' }).click();
await a.getByText('Counter').first().waitFor();
await a.waitForTimeout(500);
await a.screenshot({ path: `${OUT}/admin-printers.png` });
await a.getByRole('button', { name: 'Edit' }).nth(1).click();
await a.waitForTimeout(400);
await a.screenshot({ path: `${OUT}/admin-printer-edit.png` });
await a.keyboard.press('Escape');
await a.getByRole('link', { name: 'Reports' }).click();
await a.getByRole('button', { name: 'One day' }).click();
await a.locator('tbody tr').first().click();
await a.getByText('Item sales').waitFor();
await a.waitForTimeout(800);
await a.screenshot({ path: `${OUT}/admin-reports.png`, fullPage: true });
await a.getByRole('link', { name: 'Dashboard' }).click();
await a.waitForTimeout(800);
await a.screenshot({ path: `${OUT}/admin-dashboard.png` });

await browser.close();
for (const s of sinks) s.close();
console.log(`fake printers got: kitchen ${received.kitchen.length} jobs, counter ${received.counter.length} jobs`);
const q = (await j('GET', '/print-jobs?limit=200', undefined, owner)).printers.map((p) => `${p.name}: ${p.status}, ${p.queued} waiting`);
console.log(q.join(' | '));
console.log(problems.length ? 'PROBLEMS:\n' + problems.join('\n') : 'no console errors, no external requests');
