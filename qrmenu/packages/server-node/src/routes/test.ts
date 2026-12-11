/** Test-only endpoints (QRMENU_TEST_API=1). The Android host offers the same in debug builds. */
import { rmSync } from 'node:fs';
import { backupsDir, newBackupState } from '../backup.js';
import { defaultLimits } from '../context.js';
import { DEFAULT_PRINT_RETRY_MS } from '../print/queue.js';
import { ensureOwner, seedDemo, wipeData } from '../seed.js';
import type { HandlerMap } from './types.js';

export const testHandlers: HandlerMap = {
  testReset: ({ ctx, body }) => {
    ctx.clock.reset();
    wipeData(ctx);
    rmSync(backupsDir(ctx.config.dataDir), { recursive: true, force: true });
    ctx.backup = newBackupState();
    ctx.limits = { ...defaultLimits() };
    if (body.limits?.order_interval_ms !== undefined) ctx.limits.orderIntervalMs = body.limits.order_interval_ms;
    if (body.limits?.calls_per_hour !== undefined) ctx.limits.callsPerHour = body.limits.calls_per_hour;
    ctx.printer.clear();
    ctx.printer.retryBaseMs = body.limits?.print_retry_ms ?? DEFAULT_PRINT_RETRY_MS;
    ctx.printer.sendOptions = body.limits?.print_retry_ms !== undefined ? { connectTimeoutMs: 1500, statusTimeoutMs: 200 } : {};
    if (body.seed === 'empty') return { users: [], tables: [], categories: [], items: [] };
    if (body.seed === 'fresh') {
      // like the very first start of a new install: Owner with PIN 1234, setup wizard needed
      ensureOwner(ctx, '1234');
      const owner = ctx.db.prepare(`SELECT id, name FROM users WHERE role = 'owner'`).get() as { id: string; name: string };
      return { users: [{ id: owner.id, name: owner.name, role: 'owner', pin: '1234' }], tables: [], categories: [], items: [] };
    }
    return seedDemo(ctx);
  },
  testClock: ({ ctx, body }) => ({ server_time: ctx.clock.advance(body.advance_ms) }),
};
