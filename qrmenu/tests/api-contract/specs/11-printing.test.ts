/**
 * Phase 2 printing (spec Section 12) against fake LAN printers (TCP, like port 9100):
 * KOT routing by category, ADD-ON heading, Urdu on slips, 58/80 mm raster, test print,
 * printer off -> job waits -> prints by itself when the printer is back, paper out,
 * bill + cash drawer, reprint (COPY), cancel, preview PNG, printer admin.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PrintJobResponseSchema,
  PrintJobsResponseSchema,
  PrinterResponseSchema,
  PrintersResponseSchema,
  PrinterRetryResponseSchema,
  type PrintJob,
  type SlipDoc,
} from '@qrmenu/shared';
import { del, expectError, expectOk, expectSchema, Fixture, get, line, openWs, patch, post, put, reset } from '../lib/api';
import { deadPort, parseEscPos, PrinterSink, SINK_HOST } from '../lib/printer-sink';

let fx: Fixture;
const sinks: PrinterSink[] = [];
beforeEach(async () => {
  fx = await reset({ limits: { print_retry_ms: 150 } });
});
afterEach(async () => {
  await Promise.all(sinks.splice(0).map((s) => s.close()));
});

async function sink(port = 0) {
  const s = await PrinterSink.start(port);
  sinks.push(s);
  return s;
}

async function addPrinter(body: Record<string, unknown>) {
  const res = await post('/admin/printers', body, { token: await fx.token('owner') });
  expectOk(res, 201);
  return expectSchema(PrinterResponseSchema, res.body).printer;
}

async function categoryId(name: string) {
  return fx.data.categories.find((c) => c.name_en === name)!.id;
}

/** All text on a slip (for checking what is printed without OCR). */
function slipText(slip: SlipDoc): string {
  return slip.blocks
    .map((b) => (b.t === 'text' ? b.text : b.t === 'row' ? b.cols.map((c) => c.text).join(' | ') : ''))
    .filter(Boolean)
    .join('\n');
}

async function jobs(query = '') {
  const res = await get(`/print-jobs${query}`, { token: await fx.token('cashier') });
  expectOk(res);
  return expectSchema(PrintJobsResponseSchema, res.body);
}

async function waitJob(pred: (j: PrintJob) => boolean, timeoutMs = 6000): Promise<PrintJob> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const found = (await jobs()).jobs.find(pred);
    if (found) return found;
    if (Date.now() > end) throw new Error('print job not found in time');
    await new Promise((r) => setTimeout(r, 60));
  }
}

describe('KOT routing (drinks to bar, food to kitchen)', () => {
  it('each printer gets only its categories; 80 mm and 58 mm rasters; Urdu and notes on the KOT; ADD-ON heading', async () => {
    const kitchenSink = await sink();
    const barSink = await sink();
    const kitchen = await addPrinter({ name: 'Kitchen', connection: 'lan', address: kitchenSink.address, paper_width: 80, use_for: 'kitchen' });
    const bar = await addPrinter({ name: 'Bar', connection: 'lan', address: barSink.address, paper_width: 58, use_for: 'bar' });
    expectOk(await patch(`/admin/categories/${await categoryId('Drinks')}`, { printer_id: bar.id }, { token: await fx.token('manager') }));

    const phone = await fx.join('5');
    const o = await post(
      '/public/orders',
      { items: [line(fx.item('Chicken Tikka').id, 2, { note: 'کم مرچ' }), line(fx.item('Mint Margarita').id, 1)], note: 'جلدی کریں' },
      { token: phone.token, deviceId: phone.deviceId },
    );
    expectOk(o, 201);
    const [kJob] = await kitchenSink.waitForJobs(1);
    const [bJob] = await barSink.waitForJobs(1);
    const k = parseEscPos(kJob);
    const b = parseEscPos(bJob);
    expect(k).toMatchObject({ width: 576, cut: true, drawer: false });
    expect(b).toMatchObject({ width: 384, cut: true });
    expect(k.height).toBeGreaterThan(200);

    // the printer has the bytes; the job is marked done a moment later (slow phones: Android emulator)
    await waitJob((j) => j.kind === 'kot' && j.printer_id === kitchen.id && j.status === 'done');
    await waitJob((j) => j.kind === 'kot' && j.printer_id === bar.id && j.status === 'done');
    const list = await jobs('?kind=kot');
    const kot = list.jobs.find((j) => j.printer_id === kitchen.id)!;
    const barKot = list.jobs.find((j) => j.printer_id === bar.id)!;
    expect(kot.status).toBe('done');
    expect(kot.printed_at).toBeGreaterThan(0);
    const kText = slipText(kot.slip);
    expect(kText).toContain('TABLE 5');
    expect(kText).toContain(`#${o.body.order.day_no}`);
    expect(kText).toContain('Chicken Tikka');
    expect(kText).toContain('چکن تکہ'); // Urdu item name (slip language "both")
    expect(kText).not.toContain('Mint');
    expect(kText).not.toMatch(/Rs|650/); // no prices on a KOT
    expect(kot.slip.blocks.some((x) => x.t === 'text' && x.invert && x.text === 'کم مرچ')).toBe(true); // item note inverted
    expect(kot.slip.blocks.some((x) => x.t === 'text' && x.invert && x.text.includes('جلدی کریں'))).toBe(true); // order note
    expect(slipText(barKot.slip)).toContain('Mint Margarita');
    expect(slipText(barKot.slip)).not.toContain('Chicken');
    expect(barKot.slip.paper).toBe(58);

    // second order of the same table prints with "ADD-ON"
    const o2 = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: o.body.session_token, deviceId: phone.deviceId });
    expectOk(o2, 201);
    await kitchenSink.waitForJobs(2);
    const addon = (await jobs('?kind=kot')).jobs.find((j) => j.ref_id === o2.body.order.id)!;
    expect(slipText(addon.slip)).toContain('ADD-ON');
    expect(barSink.jobs).toHaveLength(1); // nothing for the bar in that order

    // the PNG preview is the bitmap that goes to the printer
    const png = await get(`/print-jobs/${kot.id}/preview`, { token: await fx.token('cashier') });
    expectOk(png);
    expect(png.headers.get('content-type')).toContain('image/png');
    const buf = png.body as Buffer;
    expect(buf.subarray(1, 4).toString()).toBe('PNG');
    expect(buf.readUInt32BE(16)).toBe(576);
    expect(buf.readUInt32BE(20)).toBe(k.height);
    expectError(await get(`/print-jobs/${kot.id}/preview`, { token: await fx.token('kitchen') }), 'FORBIDDEN');
  });

  it('categories without a printer go to the kitchen printer; approval mode prints after approval; no printer = no job', async () => {
    const kitchenSink = await sink();
    // no printers yet: ordering still works, nothing queued
    const before = await post('/orders', { table_id: fx.table('1').id, items: [line(fx.item('Kheer').id)] }, { token: await fx.token('waiter') });
    expectOk(before, 201);
    expect((await jobs()).jobs).toHaveLength(0);
    await addPrinter({ name: 'Bar only', connection: 'lan', address: (await sink()).address, use_for: 'bar' });
    const kitchen = await addPrinter({ name: 'Kitchen', connection: 'lan', address: kitchenSink.address, use_for: 'kitchen' });
    expectOk(await put('/admin/settings', { order_approval: 'all' }, { token: await fx.token('owner') }));
    const phone = await fx.join('2');
    const o = await post('/public/orders', { items: [line(fx.item('Mint Margarita').id)] }, { token: phone.token, deviceId: phone.deviceId });
    expect(o.body.order.status).toBe('pending_approval');
    await new Promise((r) => setTimeout(r, 200));
    expect(kitchenSink.jobs).toHaveLength(0); // not before approval
    expectOk(await post(`/orders/${o.body.order.id}/approve`, undefined, { token: await fx.token('waiter') }));
    await kitchenSink.waitForJobs(1);
    const j = (await jobs()).jobs.find((x) => x.ref_id === o.body.order.id)!;
    expect(j.printer_id).toBe(kitchen.id); // Drinks has no printer: goes to the kitchen printer, not the bar
  });
});

describe('print queue: printer off, paper out, retry', () => {
  it('printer off: job waits, cashier gets printer.status, prints by itself when the printer is back', async () => {
    const port = await deadPort();
    const p = await addPrinter({ name: 'Kitchen', connection: 'lan', address: `${SINK_HOST}:${port}`, use_for: 'kitchen' });
    const cashierWs = await openWs({ token: await fx.token('cashier') });
    const kitchenWs = await openWs({ token: await fx.token('kitchen') });
    await cashierWs.waitFor((m) => m.type === 'hello');
    await kitchenWs.waitFor((m) => m.type === 'hello');
    const o = await post('/orders', { table_id: fx.table('3').id, items: [line(fx.item('Kheer').id)] }, { token: await fx.token('waiter') });
    expectOk(o, 201);
    const offline = await cashierWs.waitFor((m) => m.type === 'printer.status' && m.data.status === 'offline', 5000);
    expect(offline.data).toMatchObject({ id: p.id, queued: 1 });
    expect(offline.data.last_error).toMatch(/refused|reachable/i);
    const waiting = await waitJob((j) => j.ref_id === o.body.order.id && j.attempts >= 1);
    expect(waiting.status).toBe('queued');
    expect(waiting.last_error).toBeTruthy();
    expect((await jobs('?status=queued')).printers.find((x) => x.id === p.id)).toMatchObject({ status: 'offline', queued: 1 });
    expect(kitchenWs.messages.some((m) => m.type === 'printer.status')).toBe(false); // only cashier and owner

    // printer comes back on the same address
    const back = await sink(port);
    const r = await post(`/printers/${p.id}/retry`, undefined, { token: await fx.token('cashier') });
    expectOk(r);
    expect(expectSchema(PrinterRetryResponseSchema, r.body).retried).toBeGreaterThanOrEqual(0);
    await back.waitForJobs(1, 6000);
    const online = await cashierWs.waitFor((m) => m.type === 'printer.status' && m.data.status === 'online', 5000);
    expect(online.data).toMatchObject({ id: p.id, queued: 0, last_error: null });
    expect((await waitJob((j) => j.ref_id === o.body.order.id && j.status === 'done')).attempts).toBeGreaterThanOrEqual(2);
    cashierWs.close();
    kitchenWs.close();
  });

  it('paper out: the job waits with a clear error and prints after the paper is changed', async () => {
    const s = await sink();
    s.paperOut = true;
    const p = await addPrinter({ name: 'Counter', connection: 'lan', address: s.address, use_for: 'all' });
    const res = await post(`/admin/printers/${p.id}/test`, undefined, { token: await fx.token('owner') });
    expectOk(res);
    const job = expectSchema(PrintJobResponseSchema, res.body).job;
    expect(job.status).toBe('queued');
    expect(job.last_error).toMatch(/paper/i);
    s.paperOut = false;
    expectOk(await post(`/printers/${p.id}/retry`, undefined, { token: await fx.token('cashier') }));
    await s.waitForJobs(1);
    expect((await waitJob((j) => j.id === job.id && j.status === 'done')).last_error).toBeNull();
  });

  it('a waiting job can be cancelled; a printed one cannot', async () => {
    const p = await addPrinter({ name: 'Off', connection: 'lan', address: `${SINK_HOST}:${await deadPort()}`, use_for: 'all' });
    const test = (await post(`/admin/printers/${p.id}/test`, undefined, { token: await fx.token('owner') })).body.job;
    // the queue keeps retrying the switched-off printer; a slip that is being sent at this very
    // moment cannot be cancelled (409), so ask again once that try is over (slow phones: Android emulator)
    let c = await post(`/print-jobs/${test.id}/cancel`, undefined, { token: await fx.token('cashier') });
    for (let i = 0; i < 100 && c.status === 409 && /printing right now/.test(c.body?.error?.message ?? ''); i++) {
      await new Promise((r) => setTimeout(r, 100));
      c = await post(`/print-jobs/${test.id}/cancel`, undefined, { token: await fx.token('cashier') });
    }
    expectOk(c);
    expect(expectSchema(PrintJobResponseSchema, c.body).job.status).toBe('cancelled');
    const s = await sink();
    const ok = await addPrinter({ name: 'On', connection: 'lan', address: s.address, use_for: 'kitchen' });
    const done = (await post(`/admin/printers/${ok.id}/test`, undefined, { token: await fx.token('owner') })).body.job;
    expect(done.status).toBe('done');
    expectError(await post(`/print-jobs/${done.id}/cancel`, undefined, { token: await fx.token('cashier') }), 'CONFLICT');
    expectError(await post('/print-jobs/nope/cancel', undefined, { token: await fx.token('cashier') }), 'NOT_FOUND');
  });
});

describe('bill printing, cash drawer, reprint', () => {
  it('bill goes to the bill printer, cash opens the drawer, a reprint says COPY', async () => {
    const counter = await sink();
    const kitchen = await sink();
    await addPrinter({ name: 'Kitchen', connection: 'lan', address: kitchen.address, use_for: 'kitchen' });
    const billPrinter = await addPrinter({ name: 'Counter', connection: 'lan', address: counter.address, use_for: 'bill', paper_width: 80, open_drawer: true });
    const cashier = await fx.token('cashier');
    const o = await post('/orders', { table_id: fx.table('4').id, items: [line(fx.item('Chicken Tikka').id, 2)] }, { token: await fx.token('waiter') });
    await kitchen.waitForJobs(1);
    const made = await post(`/sessions/${o.body.order.session_id}/bill`, { discount: { type: 'percent', value: 1000 } }, { token: cashier });
    expectOk(made);
    expect(made.body.print_job).toMatchObject({ kind: 'bill', printer_id: billPrinter.id });
    await counter.waitForJobs(1);
    const text = slipText(made.body.print_job.slip);
    expect(text).toContain(`Bill # ${made.body.bill.bill_no}`);
    expect(text).toContain('Table 4');
    expect(text).toContain('Discount (10%)');
    expect(text).toContain('Tax (16%)');
    expect(text).toMatch(/TOTAL \| Rs 1,357(\.20)?/);
    expect(text).not.toContain('COPY');
    expect(parseEscPos(counter.jobs[0])).toMatchObject({ width: 576, cut: true, drawer: false });

    expectOk(await post(`/bills/${made.body.bill.id}/payments`, { method: 'cash', amount: made.body.bill.total, tendered: 150000 }, { token: cashier }), 201);
    await counter.waitForJobs(2);
    expect(parseEscPos(counter.jobs[1])).toMatchObject({ drawer: true, height: 0 });

    const re = await post(`/bills/${made.body.bill.id}/print`, {}, { token: cashier });
    expectOk(re);
    await counter.waitForJobs(3);
    const copyText = slipText(re.body.print_job.slip);
    expect(copyText).toContain('COPY');
    expect(copyText).toContain('Cash');
    expect(copyText).toContain('Change');
    expect(copyText).toContain('PAID');

    // reprint from the queue: a bill again says COPY; a KOT is printed again as it was
    const fromQueue = await post(`/print-jobs/${made.body.print_job.id}/reprint`, undefined, { token: cashier });
    expectOk(fromQueue, 201);
    expect(slipText(fromQueue.body.job.slip)).toContain('COPY');
    const kot = (await jobs('?kind=kot')).jobs[0];
    const kotAgain = await post(`/print-jobs/${kot.id}/reprint`, undefined, { token: cashier });
    expectOk(kotAgain, 201);
    expect(kotAgain.body.job.title).toContain('(reprint)');
    await kitchen.waitForJobs(2);
    expect((await get(`/bills/${made.body.bill.id}`, { token: cashier })).body.bill.printed_count).toBe(3);
  });
});

describe('printers (Owner)', () => {
  it('add, list, test print with Urdu and English, update, delete; address is checked', async () => {
    const owner = await fx.token('owner');
    const s = await sink();
    const p = await addPrinter({ name: 'Counter 58', connection: 'lan', address: s.address, paper_width: 58, use_for: 'all' });
    expect(p).toMatchObject({ status: 'unknown', queued: 0, active: true, open_drawer: false, category_ids: [] });
    expectError(await post('/admin/printers', { name: 'Bad', connection: 'lan', address: 'http://x' }, { token: owner }), 'VALIDATION_ERROR');
    expectError(await post('/admin/printers', { name: 'BT', connection: 'bluetooth', address: '12345' }, { token: owner }), 'VALIDATION_ERROR');
    const bt = await addPrinter({ name: 'BT', connection: 'bluetooth', address: '00:11:22:AA:BB:CC', paper_width: 58 });
    expectError(await post('/admin/printers', { name: 'X', connection: 'lan', address: '10.0.0.5' }, { token: await fx.token('manager') }), 'FORBIDDEN');

    const t = await post(`/admin/printers/${p.id}/test`, undefined, { token: owner });
    expectOk(t);
    const job = expectSchema(PrintJobResponseSchema, t.body).job;
    expect(job).toMatchObject({ kind: 'test', status: 'done' });
    const text = slipText(job.slip);
    expect(text).toMatch(/English:/);
    expect(text).toMatch(/اردو/);
    expect(text).toContain('58 mm (384 dots)');
    expect(parseEscPos((await s.waitForJobs(1))[0]).width).toBe(384);

    const list = expectSchema(PrintersResponseSchema, (await get('/admin/printers', { token: owner })).body).printers;
    expect(list.map((x) => x.name)).toEqual(['Counter 58', 'BT']);
    expect(list[0].status).toBe('online');

    const drinks = await categoryId('Drinks');
    expectOk(await patch(`/admin/categories/${drinks}`, { printer_id: p.id }, { token: owner }));
    const up = await patch(`/admin/printers/${p.id}`, { name: 'Counter 80', paper_width: 80, open_drawer: true }, { token: owner });
    expectOk(up);
    expect(expectSchema(PrinterResponseSchema, up.body).printer).toMatchObject({ name: 'Counter 80', paper_width: 80, open_drawer: true, category_ids: [drinks] });
    expectError(await patch(`/admin/printers/${p.id}`, { connection: 'bluetooth' }, { token: owner }), 'VALIDATION_ERROR');

    expectOk(await del(`/admin/printers/${p.id}`, { token: owner }));
    expectOk(await del(`/admin/printers/${bt.id}`, { token: owner }));
    expect((await get('/admin/printers', { token: owner })).body.printers).toEqual([]);
    const cats = (await get('/admin/categories', { token: owner })).body.categories;
    expect(cats.find((c: { id: string }) => c.id === drinks).printer_id).toBeNull();
    expectError(await del(`/admin/printers/${p.id}`, { token: owner }), 'NOT_FOUND');
    expectError(await patch(`/admin/categories/${drinks}`, { printer_id: p.id }, { token: owner }), 'NOT_FOUND');
  });
});
