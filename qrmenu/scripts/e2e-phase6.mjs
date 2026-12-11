/**
 * Phase 6 (pilot) browser check + screenshots (Playwright, Chromium): "Report a problem" from a
 * staff screen, the owner's update banner, Admin → Support (errors, staff messages, update card)
 * in English and Urdu, and "Export logs".
 *
 * The update feed is a small local web server started by this script (port 8099), so no internet is used:
 *   QRMENU_DATA_DIR=/tmp/qr6 npm run seed:demo
 *   QRMENU_DATA_DIR=/tmp/qr6 PORT=8086 QRMENU_UPDATE_URL=http://127.0.0.1:8099/latest.json npm start
 * then: QRMENU_URL=http://localhost:8086 node scripts/e2e-phase6.mjs docs/screenshots 2
 * Exits with 1 on a console error, a page error or a request that leaves the LAN server.
 */
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import fs from 'node:fs';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const BASE = process.env.QRMENU_URL ?? 'http://localhost:8086';
const OUT = process.argv[2] ?? 'docs/screenshots';
const scale = Number(process.argv[3] ?? 1);
fs.mkdirSync(OUT, { recursive: true });

// ---- the "website" with the update feed (docs/pilot/latest.json shape) ----
const feed = {
  version: '0.2.0',
  released: '2027-01-20',
  notes_en: '• Kitchen board shows the waiting time in red after 15 minutes\n• Faster bill printing on Bluetooth printers\n• Fixes from the pilot restaurants',
  notes_ur: '• 15 منٹ کے بعد کچن بورڈ پر انتظار کا وقت سرخ\n• بلوٹوتھ پرنٹر پر بل جلدی پرنٹ\n• پائلٹ ریسٹورنٹس کے مسائل ٹھیک',
  url_pc: 'https://downloads.example.com/IronicXsoft-QRMenu-Setup-0.2.0.exe',
  url_android: 'https://downloads.example.com/IronicXsoft-QRMenu-Server-0.2.0.apk',
};
const feedServer = createServer((req, res) => {
  if (req.url === '/latest.json') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(feed));
  } else res.writeHead(404).end();
});
await new Promise((r) => feedServer.listen(8099, '127.0.0.1', r));

const j = async (method, path, body, token) => {
  const r = await fetch(BASE + '/api/v1' + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), 'x-device-id': 'e2ephase6001', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(method + ' ' + path + ' ' + r.status + ' ' + t);
  return t ? JSON.parse(t) : null;
};
const staff = (await j('GET', '/auth/staff')).staff;
const login = async (role, pin) => (await j('POST', '/auth/login', { user_id: staff.find((s) => s.role === role).id, pin })).token;
const owner = await login('owner', '1234');

// a kitchen printer that is switched off: its first failure goes in the Support page's error log
const printer = (await j('POST', '/admin/printers', { name: 'Kitchen printer', connection: 'lan', address: '127.0.0.1:9', use_for: 'kitchen' }, owner)).printer;
const test = await j('POST', `/admin/printers/${printer.id}/test`, undefined, owner);
if (test.job.status === 'done') throw new Error('the switched-off test printer printed?');
// a message from the kitchen (the waiter's is sent in the browser below)
await j('POST', '/feedback', { category: 'idea', text: 'Please make the order numbers bigger on the kitchen TV.', screen: '/kitchen' }, await login('kitchen', '5555'));
await new Promise((r) => setTimeout(r, 2500));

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
const shot = (page, name, opts = {}) => page.screenshot({ path: `${OUT}/${name}.png`, ...opts });

// ---- waiter phone: "Report a problem" ----
const phone = await browser.newContext({ ...devices['Pixel 7'], locale: 'en-US' });
const w = await phone.newPage();
watch(w, 'waiter');
await uiLogin(w, staff.find((s) => s.role === 'waiter').name, '4444', '/waiter');
await w.getByRole('button', { name: 'Report a problem' }).click();
await w.getByRole('radio', { name: 'Problem' }).click();
await w.getByRole('textbox').fill('8:15 pm: table 4 order did not reach the kitchen, I told the cook by hand.');
await w.waitForTimeout(300);
await shot(w, 'p6-feedback-sheet');
await w.getByRole('button', { name: 'Send' }).click();
await w.getByText('Thank you. The owner will see it.').waitFor();
await shot(w, 'p6-feedback-sent');

// ---- owner PC: update banner + Support page ----
const pc = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: scale, acceptDownloads: true });
const a = await pc.newPage();
watch(a, 'owner');
await uiLogin(a, 'Owner', '1234', '/admin');
await a.getByText('New version 0.2.0 is available.').waitFor();
await shot(a, 'p6-update-banner');
await a.getByRole('link', { name: /See/ }).click();
await a.waitForURL(/\/admin\/support/);
await a.getByText('printer not answering').first().waitFor();
await a.getByText('table 4 order did not reach the kitchen').waitFor();
await a.waitForTimeout(500);
await shot(a, 'p6-support', { fullPage: true });

// "Export logs" really downloads the zip
const [download] = await Promise.all([a.waitForEvent('download'), a.getByRole('button', { name: 'Export logs' }).click()]);
const zipName = download.suggestedFilename();
if (!/^qrmenu-support-\d{8}-\d{4}\.zip$/.test(zipName)) problems.push(`[owner] unexpected support zip name ${zipName}`);
const zipPath = await download.path();
const zipBytes = fs.statSync(zipPath).size;
if (zipBytes < 500) problems.push(`[owner] support zip too small: ${zipBytes} bytes`);

// "Check now" with the internet gone: the page says so calmly
feedServer.close();
await new Promise((r) => setTimeout(r, 300));
await a.getByRole('button', { name: 'Check now' }).click();
await a.getByText('Could not check: no internet').waitFor();
await a.locator('section').first().scrollIntoViewIfNeeded();
await shot(a, 'p6-update-offline');

// Urdu
await a.getByRole('button', { name: 'اردو' }).click();
await a.reload();
await a.waitForTimeout(800);
await shot(a, 'p6-support-ur', { fullPage: true });

await browser.close();
console.log(`support zip: ${zipName} (${zipBytes} bytes)`);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('Phase 6 e2e OK: no console errors, no requests outside the LAN server');
