/**
 * Phase 3 (Section 15, Version B): "200 phones simulated". A short version of
 * scripts/load-test.mjs that runs with the other tests: 200 phones on 40 tables join, load the
 * menu and keep a live connection; 3 kitchen screens; 40 orders in bursts of 10 at the same
 * moment. Every order must be on every kitchen screen exactly once, within 1 second, and every
 * status change must reach every phone at that table.
 * (The full run, 50 orders/hour for 4 hours: node scripts/load-test.mjs, see README.)
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectOk, Fixture, get, line, newDeviceId, openWs, patch, post, reset, type WsClient } from '../lib/api';

const TABLES = 40;
const PER_TABLE = 5;
const KITCHENS = 3;

let fx: Fixture;
const sockets: WsClient[] = [];
interface Phone {
  deviceId: string;
  token: string;
  ws: WsClient | null;
}
const tables: { label: string; qr: string; phones: Phone[] }[] = [];

beforeAll(async () => {
  fx = await reset({ limits: { order_interval_ms: 0 } });
  const owner = await fx.token('owner');
  const existing = (await get('/admin/tables', { token: owner })).body.tables as { label: string; qr_token: string }[];
  for (let i = 1; i <= TABLES; i++) {
    const label = `L${i}`;
    let t = existing.find((x) => x.label === label);
    if (!t) {
      const r = await post('/admin/tables', { label, seats: PER_TABLE }, { token: owner });
      expectOk(r, 201);
      t = r.body.table;
    }
    tables.push({ label, qr: t!.qr_token, phones: [] });
  }
}, 60_000);

afterAll(() => {
  while (sockets.length) sockets.pop()!.close();
});

describe('200 phones (Phase 3 load)', () => {
  it('200 phones join, load the menu (ETag) and connect', async () => {
    const started = Date.now();
    await Promise.all(
      tables.map(async (t) => {
        for (let p = 0; p < PER_TABLE; p++) {
          const deviceId = newDeviceId();
          const j = await post('/public/session/join', { table: t.label, qr_token: t.qr }, { deviceId });
          expectOk(j);
          t.phones.push({ deviceId, token: j.body.session_token, ws: null });
        }
      }),
    );
    const first = await get('/public/menu');
    expectOk(first);
    const etag = first.headers.get('etag')!;
    const again = await Promise.all(tables.flatMap((t) => t.phones.map((p) => get('/public/menu', { deviceId: p.deviceId, headers: { 'if-none-match': etag } }))));
    expect(again.every((r) => r.status === 304)).toBe(true);
    expect(tables.flatMap((t) => t.phones)).toHaveLength(TABLES * PER_TABLE);
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 30_000);

  it('40 orders in bursts of 10: on all 3 kitchen screens exactly once, within 1 s; status reaches every phone at the table', async () => {
    const kitchenToken = await fx.token('kitchen');
    const kitchens: WsClient[] = [];
    for (let k = 0; k < KITCHENS; k++) {
      const ws = await openWs({ token: kitchenToken });
      sockets.push(ws);
      await ws.waitFor((m) => m.type === 'hello');
      kitchens.push(ws);
    }
    const items = [fx.item('Seekh').id, fx.item('Kheer').id, fx.item('Chicken Tikka').id];
    const ordered: { id: string; t0: number; table: (typeof tables)[number] }[] = [];

    for (let burst = 0; burst < 4; burst++) {
      const batch = tables.slice(burst * 10, burst * 10 + 10);
      const t0 = Date.now();
      const results = await Promise.all(
        batch.map((t, i) => post('/public/orders', { items: [line(items[i % 3], 1 + (i % 2))] }, { token: t.phones[0].token, deviceId: t.phones[0].deviceId })),
      );
      results.forEach((r, i) => {
        expectOk(r, 201);
        ordered.push({ id: r.body.order.id, t0, table: batch[i] });
      });
      // the first order opens the session: every phone at the table joins it and connects
      await Promise.all(
        batch.map(async (t) => {
          for (const p of t.phones) {
            const j = await post('/public/session/join', { table: t.label, qr_token: t.qr }, { deviceId: p.deviceId });
            expectOk(j);
            p.token = j.body.session_token;
            p.ws = await openWs({ session_token: p.token });
            sockets.push(p.ws);
          }
        }),
      );
    }
    expect(ordered).toHaveLength(40);

    const delays: number[] = [];
    for (const o of ordered) {
      for (const k of kitchens) {
        const ev = await k.waitFor((m) => m.type === 'order.created' && m.data?.id === o.id, 2000);
        delays.push((ev.receivedAt ?? Date.now()) - o.t0);
      }
    }
    for (const k of kitchens) {
      const ids = k.messages.filter((m) => m.type === 'order.created').map((m) => (m.data as { id: string }).id);
      expect(new Set(ids).size).toBe(ids.length); // no duplicates
      expect(ids.length).toBe(40);
    }

    // kitchen starts every order: all 5 phones at each table see "preparing"
    await Promise.all(ordered.map((o) => patch(`/orders/${o.id}/status`, { status: 'preparing' }, { token: kitchenToken }).then((r) => expectOk(r))));
    for (const o of ordered) {
      for (const p of o.table.phones) {
        await p.ws!.waitFor((m) => m.type === 'order.updated' && m.data?.id === o.id && m.data?.status === 'preparing', 2000);
      }
    }
    expect(Math.max(...delays)).toBeLessThan(1000);
  }, 60_000);
});
