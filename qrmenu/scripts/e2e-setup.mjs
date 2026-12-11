/**
 * Phase 3 browser check: a brand-new install, from the first-start wizard to the first
 * customer order (spec gate: "install se pehla order 15 minute mein"), plus Admin → System → Backups.
 * A fake LAN printer runs inside this script on port 9101 so the first KOT really "prints".
 *
 * Start a server on an EMPTY data folder first (no seed):
 *   QRMENU_DATA_DIR=/tmp/qr-new PORT=8080 npm start
 * then: node scripts/e2e-setup.mjs docs/screenshots 2
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const BASE = process.env.QRMENU_URL ?? 'http://localhost:8080';
const OUT = process.argv[2] ?? 'docs/screenshots';
const scale = Number(process.argv[3] ?? 1);
fs.mkdirSync(OUT, { recursive: true });

const kot = [];
const printer = net.createServer((s) => {
  const chunks = [];
  s.on('data', (d) => chunks.push(d));
  s.on('end', () => {
    kot.push(Buffer.concat(chunks));
    s.end();
  });
});
await new Promise((r) => printer.listen(9101, '127.0.0.1', r));

const j = async (method, path, body, token) => {
  const r = await fetch(BASE + '/api/v1' + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(method + ' ' + path + ' ' + r.status + ' ' + t);
  return t ? JSON.parse(t) : null;
};

const status = await j('GET', '/setup');
if (!status.needed) throw new Error('This server is already set up: start it on an empty QRMENU_DATA_DIR');

const problems = [];
const browser = await chromium.launch();
function watch(page, name) {
  page.on('console', (m) => m.type() === 'error' && problems.push(`[${name}] console: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`[${name}] pageerror: ${e.message}`));
  page.on('request', (r) => {
    if (!r.url().startsWith(BASE) && !r.url().startsWith(BASE.replace(/^http/, 'ws')) && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) problems.push(`[${name}] EXTERNAL request: ${r.url()}`);
  });
}
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png` });

const t0 = Date.now();
const pc = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: scale, locale: 'en-US', acceptDownloads: true });
const a = await pc.newPage();
watch(a, 'counter-pc');

// the start page sends a new install to the wizard
await a.goto(BASE + '/');
await a.waitForURL(/\/setup$/);
await a.getByRole('button', { name: 'اردو' }).click();
await a.waitForTimeout(300);
await shot(a, 'setup-welcome-urdu');
await a.getByRole('button', { name: 'English' }).click();
await shot(a, 'setup-welcome');
await a.getByRole('button', { name: 'Start setup' }).click();

await a.getByLabel('Restaurant name (English)').fill('Bismillah Tikka House');
await a.getByLabel('Restaurant name (Urdu, optional)').fill('بسم اللہ تکہ ہاؤس');
await a.getByLabel('Address (prints on the bill)').fill('GT Road, Gujranwala');
await a.getByLabel('Phone (prints on the bill)').fill('0300-7654321');
await shot(a, 'setup-restaurant');
await a.getByRole('button', { name: 'Next' }).click();

await a.getByRole('spinbutton').fill('12');
await shot(a, 'setup-tables');
await a.getByRole('button', { name: 'Next' }).click();

await a.getByLabel('Your name').fill('Malik Sahib');
await a.getByLabel('New PIN (4 to 6 digits)').fill('4321');
await a.getByLabel('PIN again').fill('4321');
await a.getByRole('button', { name: 'Next' }).click();

await a.getByLabel('WiFi name (SSID)').fill('Bismillah-Guest');
await a.getByLabel('WiFi password').fill('tikka2026');
await shot(a, 'setup-wifi');
await a.getByRole('button', { name: 'Next' }).click();

await a.getByRole('button', { name: 'Add printer' }).click();
await a.getByLabel('LAN / WiFi (IP address)').fill('127.0.0.1:9101');
await shot(a, 'setup-printers');
await a.getByRole('button', { name: 'Next' }).click();
await shot(a, 'setup-review');
await a.getByRole('button', { name: 'Finish setup' }).click();
await a.getByText('Ready!').waitFor();
await a.waitForTimeout(300);
await shot(a, 'setup-done');
const tWizard = Date.now();

await a.getByRole('button', { name: 'Print QR cards' }).click();
await a.waitForSelector('svg');
await a.waitForTimeout(600);
await shot(a, 'setup-qr-cards');

// a customer scans table 1 and orders from the sample menu
const session = JSON.parse(await a.evaluate(() => localStorage.getItem('qrmenu.staff') ?? 'null'));
const token = session?.token;
if (!token) throw new Error('owner was not logged in by the wizard');
const tables = (await j('GET', '/admin/tables', undefined, token)).tables;
const t1 = tables.find((t) => t.label === '1');
const phone = await browser.newContext({ ...devices['iPhone 13'], locale: 'en-US' });
const p = await phone.newPage();
watch(p, 'customer');
await p.goto(t1.menu_url.replace(/^https?:\/\/[^/]+/, BASE));
await p.waitForSelector('text=Bismillah Tikka House');
const first = (await j('GET', '/public/menu')).items.find((i) => i.variants.length === 0 && i.addons.length === 0) ?? (await j('GET', '/public/menu')).items[0];
await p.getByRole('button', { name: new RegExp(first.name_en) }).first().click();
await p.getByRole('button', { name: /Add to order/ }).click();
await p.getByRole('button', { name: /View order/ }).click();
await p.getByRole('button', { name: /Place order/ }).click();
await p.waitForSelector('text=/Order #|received|kitchen/i');
const tOrder = Date.now();
await p.waitForTimeout(500);
await shot(p, 'setup-first-order-phone');
const orders = (await j('GET', '/orders?day=all', undefined, token)).orders;
for (let i = 0; i < 30 && kot.length === 0; i++) await new Promise((r) => setTimeout(r, 200));

// Admin → System → Backups
await a.goto(BASE + '/admin/system');
await a.getByRole('button', { name: 'Backup now' }).click();
await a.getByText(/Backup made/).waitFor();
await a.waitForTimeout(400);
await a.getByText('Backups', { exact: true }).scrollIntoViewIfNeeded();
await shot(a, 'admin-backups');
const dl = a.waitForEvent('download');
await a.getByRole('button', { name: 'Download backup' }).first().click();
const file = await dl;
const saved = `${OUT}/../.last-backup.qrbackup`;
await file.saveAs(saved);
const size = fs.statSync(saved).size;
fs.rmSync(saved);

await browser.close();
printer.close();
const sec = (ms) => `${Math.round(ms / 1000)} s`;
console.log(`wizard done in ${sec(tWizard - t0)} (script speed; a person needs a few minutes)`);
console.log(`first customer order ${sec(tOrder - t0)} after opening the start page; orders on server: ${orders.length}; KOT jobs printed: ${kot.length}`);
console.log(`downloaded backup: ${file.suggestedFilename()} (${size} bytes)`);
console.log(problems.length ? 'PROBLEMS:\n' + problems.join('\n') : 'no console errors, no external requests');
