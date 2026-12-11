import type { HostStatus } from '@qrmenu/shared';
import { LIMITS } from '@qrmenu/shared';
import type { BackupState } from './backup.js';
import type { Clock } from './clock.js';
import type { ServerConfig } from './config.js';
import type { DB } from './db.js';
import type { Hub } from './hub.js';
import type { PrintQueue } from './print/queue.js';

export interface RuntimeLimits {
  orderIntervalMs: number;
  callsPerHour: number;
}

export const defaultLimits = (): RuntimeLimits => ({
  orderIntervalMs: LIMITS.orderIntervalMs,
  callsPerHour: LIMITS.callsPerHourPerDevice,
});

/** Everything a request handler needs. */
export interface Ctx {
  db: DB;
  clock: Clock;
  config: ServerConfig;
  secret: Buffer;
  hub: Hub;
  limits: RuntimeLimits;
  startedAt: number;
  /** actual listening port (set after listen) */
  port: number;
  uploadsDir: string;
  /** print queue worker (spec Section 12) */
  printer: PrintQueue;
  /** automatic backup bookkeeping (Phase 3) */
  backup: BackupState;
  /** Android host only: the server phone's battery / network (host.status). Null on the PC. */
  hostStatus: HostStatus | null;
}
