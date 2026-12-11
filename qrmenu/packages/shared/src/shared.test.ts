import { describe, expect, it } from 'vitest';
import { bpToPercentString, formatMoney, mulDivRound, percentStringToBp, roundToStep, rupeesToPaisa } from './money.js';
import { randomToken, shortCode, ulid } from './ids.js';
import { can, permissionsOf, PERMISSION_MATRIX, ROLES } from './permissions.js';
import { canCancel, canTransition, kitchenTimerLevel, menuUrl, pickLang, wifiQrString } from './menu-helpers.js';
import { ENDPOINTS, buildPath } from './contract.js';
import { buildOpenApi } from './openapi.js';
import { PublicOrderBodySchema, SettingsUpdateSchema, TableCreateSchema } from './schemas.js';

describe('money', () => {
  it('mulDivRound is exact and rounds half up (away from zero)', () => {
    expect(mulDivRound(1, 1, 2)).toBe(1);
    expect(mulDivRound(-1, 1, 2)).toBe(-1);
    expect(mulDivRound(4, 1, 10)).toBe(0);
    expect(mulDivRound(5, 1, 10)).toBe(1);
    expect(mulDivRound(9_007_199_254, 9999, 10000)).toBe(9_006_298_534);
  });

  it('roundToStep', () => {
    expect(roundToStep(63800, 500)).toBe(64000);
    expect(roundToStep(63749, 500)).toBe(63500);
    expect(roundToStep(63750, 500)).toBe(64000);
    expect(roundToStep(12345, 0)).toBe(12345);
  });

  it('formatMoney', () => {
    expect(formatMoney(55000)).toBe('Rs 550');
    expect(formatMoney(55050)).toBe('Rs 550.50');
    expect(formatMoney(123456789)).toBe('Rs 1,234,567.89');
    expect(formatMoney(-500)).toBe('-Rs 5');
  });

  it('rupeesToPaisa', () => {
    expect(rupeesToPaisa('550')).toBe(55000);
    expect(rupeesToPaisa('550.5')).toBe(55050);
    expect(rupeesToPaisa(12.34)).toBe(1234);
    expect(() => rupeesToPaisa('5.555')).toThrow();
    expect(() => rupeesToPaisa('abc')).toThrow();
  });

  it('percent <-> basis points', () => {
    expect(bpToPercentString(1600)).toBe('16');
    expect(bpToPercentString(1250)).toBe('12.5');
    expect(bpToPercentString(1205)).toBe('12.05');
    expect(percentStringToBp('12.5')).toBe(1250);
  });
});

describe('ids', () => {
  it('ulid is 26 chars and increases within the same millisecond', () => {
    const t = Date.now();
    const a = ulid(t);
    const b = ulid(t);
    expect(a).toHaveLength(26);
    expect(b > a).toBe(true);
    expect(ulid(t + 1) > b).toBe(true);
  });

  it('qr token: 16 unambiguous characters', () => {
    const tok = randomToken(16);
    expect(tok).toMatch(/^[a-zA-Z2-9]{16}$/);
    expect(tok).not.toMatch(/[0O1lI]/);
    expect(new Set(Array.from({ length: 200 }, () => randomToken(16))).size).toBe(200);
    expect(shortCode()).toMatch(/^[A-Z2-9]{4}$/);
  });
});

describe('permissions (Section 4 table)', () => {
  it('matches the spec table', () => {
    expect(can('kitchen', 'orders.view')).toBe(true);
    expect(can('kitchen', 'orders.approve')).toBe(false);
    expect(can('waiter', 'orders.approve')).toBe(true);
    expect(can('cashier', 'orders.kitchen_status')).toBe(false);
    expect(can('kitchen', 'orders.kitchen_status')).toBe(true);
    expect(can('kitchen', 'orders.serve')).toBe(false);
    expect(can('waiter', 'orders.cancel')).toBe(false);
    expect(can('cashier', 'orders.cancel')).toBe(true);
    expect(can('cashier', 'menu.edit')).toBe(false);
    expect(can('manager', 'menu.edit')).toBe(true);
    expect(can('kitchen', 'items.availability')).toBe(true);
    expect(can('waiter', 'items.availability')).toBe(false);
    expect(can('manager', 'staff.manage')).toBe(false);
    expect(can('owner', 'staff.manage')).toBe(true);
    expect(can('manager', 'backup.manage')).toBe(false);
    expect(can(null, 'orders.view')).toBe(false);
  });

  it('owner has every permission', () => {
    expect(permissionsOf('owner')).toHaveLength(Object.keys(PERMISSION_MATRIX).length);
    for (const r of ROLES) expect(permissionsOf(r)).toContain('orders.view');
  });

  it('cancel rules (Section 5)', () => {
    expect(canCancel('cashier', 'new')).toBe(true);
    expect(canCancel('cashier', 'preparing')).toBe(false);
    expect(canCancel('manager', 'preparing')).toBe(true);
    expect(canCancel('owner', 'served')).toBe(false);
    expect(canCancel('waiter', 'new')).toBe(false);
  });

  it('status transitions', () => {
    expect(canTransition('new', 'preparing')).toBe(true);
    expect(canTransition('preparing', 'ready')).toBe(true);
    expect(canTransition('ready', 'served')).toBe(true);
    expect(canTransition('served', 'preparing')).toBe(false);
    expect(canTransition('pending_approval', 'preparing')).toBe(false);
  });
});

describe('menu helpers', () => {
  it('pickLang falls back to English', () => {
    expect(pickLang('Tea', 'چائے', 'ur')).toBe('چائے');
    expect(pickLang('Tea', '', 'ur')).toBe('Tea');
    expect(pickLang('Tea', 'چائے', 'en')).toBe('Tea');
  });

  it('kitchen timer: 10 min yellow, 20 min red', () => {
    expect(kitchenTimerLevel(9 * 60_000)).toBe('normal');
    expect(kitchenTimerLevel(10 * 60_000)).toBe('warning');
    expect(kitchenTimerLevel(20 * 60_000)).toBe('late');
  });

  it('wifi and menu QR strings (Section 10)', () => {
    expect(wifiQrString('CityCafe-Guest', 'pass;word', 'WPA')).toBe('WIFI:T:WPA;S:CityCafe-Guest;P:pass\\;word;;');
    expect(wifiQrString('Open', '', 'nopass')).toBe('WIFI:T:nopass;S:Open;;');
    expect(wifiQrString('', 'x', 'WPA')).toBeNull();
    expect(menuUrl('http://192.168.1.10/', '5', 'abc')).toBe('http://192.168.1.10/t/5?k=abc');
  });
});

describe('contract', () => {
  it('every endpoint id and method+path is unique', () => {
    const ids = new Set(ENDPOINTS.map((e) => e.id));
    expect(ids.size).toBe(ENDPOINTS.length);
    const routes = new Set(ENDPOINTS.map((e) => `${e.method} ${e.path}`));
    expect(routes.size).toBe(ENDPOINTS.length);
  });

  it('staff endpoints declare a permission (role check on the server)', () => {
    for (const e of ENDPOINTS) if (e.auth === 'staff' && e.id !== 'authMe') expect(e, e.id).toHaveProperty('permission');
  });

  it('buildPath', () => {
    expect(buildPath('/orders/:id/approve', { id: 'A B' })).toBe('/orders/A%20B/approve');
  });

  it('order body never accepts a price from the phone', () => {
    const ok = PublicOrderBodySchema.safeParse({ items: [{ item_id: 'x', qty: 1 }] });
    expect(ok.success).toBe(true);
    const bad = PublicOrderBodySchema.safeParse({ items: [{ item_id: 'x', qty: 1, price: 1 }] });
    expect(bad.success).toBe(false);
    const tooMany = PublicOrderBodySchema.safeParse({ items: [{ item_id: 'x', qty: 31 }] });
    expect(tooMany.success).toBe(false);
  });

  it('settings and table validation', () => {
    expect(SettingsUpdateSchema.safeParse({ server_url: 'http://192.168.1.10' }).success).toBe(true);
    expect(SettingsUpdateSchema.safeParse({ server_url: 'ftp://x' }).success).toBe(false);
    expect(SettingsUpdateSchema.safeParse({ tax_rate_bp: 10001 }).success).toBe(false);
    expect(TableCreateSchema.safeParse({ label: 'Family 2' }).success).toBe(true);
    expect(TableCreateSchema.safeParse({ label: 'a/b' }).success).toBe(false);
  });

  it('OpenAPI document covers every production endpoint', () => {
    const doc = buildOpenApi() as { paths: Record<string, Record<string, { operationId: string }>> };
    const ops = Object.values(doc.paths).flatMap((p) => Object.values(p).map((o) => o.operationId));
    for (const e of ENDPOINTS) if (!('testOnly' in e)) expect(ops).toContain(e.id);
    expect(() => JSON.stringify(doc)).not.toThrow();
  });
});

describe('release (Phase 6 update check)', () => {
  it('compares versions like semver', async () => {
    const { compareVersions } = await import('./release.js');
    expect(compareVersions('1.0.1', '1.0.0')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.1')).toBe(-1);
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0-rc.1')).toBe(1);
    expect(compareVersions('1.0.0-rc.2', '1.0.0-rc.10')).toBe(-1);
    expect(compareVersions('1.0.0-beta', '1.0.0-alpha')).toBe(1);
    expect(compareVersions('latest', '1.0.0')).toBeNull();
    expect(compareVersions('1.0', '1.0.0')).toBeNull();
  });

  it('the update feed only accepts http(s) download links', async () => {
    const { UpdateFeedSchema } = await import('./schemas.js');
    expect(UpdateFeedSchema.safeParse({ version: '1.0.1', url_pc: 'https://ironicxsoft.com/a.exe' }).success).toBe(true);
    for (const url of ['javascript:alert(1)', 'file:///C:/a.exe', 'ftp://x/a.exe', 'https://x/a b.exe']) {
      expect(UpdateFeedSchema.safeParse({ version: '1.0.1', url_pc: url }).success, url).toBe(false);
    }
  });
});
