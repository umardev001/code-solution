/** Test-only endpoints (QRMENU_TEST_API=1). The Android host offers the same in debug builds. */
import { rmSync } from 'node:fs';
import { backupsDir, newBackupState } from '../backup.js';
import { defaultLimits } from '../context.js';
import { DEFAULT_PRINT_RETRY_MS } from '../print/queue.js';
import { emitHostStatus } from '../emit.js';
import { testLicenseKeys, touchLicense } from '../license.js';
import { ensureOwner, seedDemo, wipeData } from '../seed.js';
import { logError } from '../errorlog.js';
import { newUpdateState } from '../update.js';
import type { HandlerMap } from './types.js';

export const testHandlers: HandlerMap = {
  testReset: ({ ctx, body }) => {
    ctx.clock.reset();
    wipeData(ctx);
    rmSync(backupsDir(ctx.config.dataDir), { recursive: true, force: true });
    ctx.backup = newBackupState();
    ctx.hostStatus = null;
    ctx.errors.clear();
    ctx.update = newUpdateState();
    ctx.limits = { ...defaultLimits() };
    if (body.limits?.order_interval_ms !== undefined) ctx.limits.orderIntervalMs = body.limits.order_interval_ms;
    if (body.limits?.calls_per_hour !== undefined) ctx.limits.callsPerHour = body.limits.calls_per_hour;
    ctx.printer.clear();
    ctx.printer.retryBaseMs = body.limits?.print_retry_ms ?? DEFAULT_PRINT_RETRY_MS;
    ctx.printer.sendOptions = body.limits?.print_retry_ms !== undefined ? { connectTimeoutMs: 1500, statusTimeoutMs: 1000 } : {};
    // a fresh 14 day trial from now
    touchLicense(ctx);
    if (body.seed === 'empty') return { users: [], tables: [], categories: [], items: [] };
    if (body.seed === 'fresh') {
      // like the very first start of a new install: Owner with PIN 1234, setup wizard needed
      ensureOwner(ctx, '1234');
      const owner = ctx.db.prepare(`SELECT id, name FROM users WHERE role = 'owner'`).get() as { id: string; name: string };
      return { users: [{ id: owner.id, name: owner.name, role: 'owner', pin: '1234' }], tables: [], categories: [], items: [] };
    }
    return seedDemo(ctx);
  },
  testHostStatus: ({ ctx, body }) => {
    const b = body;
    const status = {
      platform: b.platform,
      battery_pct: b.battery_pct,
      charging: b.charging,
      battery_low: b.battery_low,
      ip_addresses: b.ip_addresses,
      ip_changed: b.ip_changed,
      previous_ip: b.previous_ip,
      wifi_connected: b.wifi_connected,
      updated_at: ctx.clock.now(),
    };
    emitHostStatus(ctx, status);
    return status;
  },
  testClock: ({ ctx, body }) => ({ server_time: ctx.clock.advance(body.advance_ms) }),
  testError: ({ ctx, body }) => {
    if (body.crash === false) {
      logError(ctx, 'test', body.message, 'warn');
      return { ok: true };
    }
    throw new Error(body.message);
  },
  testUpdateFeed: ({ ctx, body }) => {
    // the cached answer stays: only a forced or an expired check reads the new feed
    ctx.update.test = { feed: body.feed, configured: body.configured ?? true };
    return { ok: true };
  },
  testLicenseKey: ({ body }) => {
    if (!testLicenseKeys.includes(body.public_key)) testLicenseKeys.push(body.public_key);
    return { ok: true };
  },
};
