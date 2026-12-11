import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ServerConfig {
  /** folder for qrmenu.db, secret.key, uploads/ */
  dataDir: string;
  host: string;
  /** fixed port, or 'auto' = try 80 then fall back to 8080 (spec Section 9) */
  port: number | 'auto';
  /** built packages/web (dist) to serve, or null */
  webDir: string | null;
  /** enables /api/v1/__test__/* (never in production) */
  testApi: boolean;
  logger: boolean;
  version: string;
}

const here = dirname(fileURLToPath(import.meta.url));

export const SERVER_VERSION = '0.1.0';

/** Version B data folder: C:\ProgramData\IronicXsoft\QRMenu\data on Windows (spec Section 6). */
export function defaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform === 'win32') {
    const base = env.ProgramData || 'C:\\ProgramData';
    return join(base, 'IronicXsoft', 'QRMenu', 'data');
  }
  return resolve(process.cwd(), 'data');
}

export function defaultWebDir(): string | null {
  const candidates = [resolve(here, '../../web/dist'), resolve(here, '../web'), resolve(process.cwd(), 'web')];
  for (const c of candidates) if (existsSync(join(c, 'index.html'))) return c;
  return null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const portEnv = env.PORT ?? env.QRMENU_PORT;
  return {
    dataDir: env.QRMENU_DATA_DIR ? resolve(env.QRMENU_DATA_DIR) : defaultDataDir(env),
    host: env.HOST ?? '0.0.0.0',
    port: portEnv ? Number(portEnv) : 'auto',
    webDir: env.QRMENU_WEB_DIR ? resolve(env.QRMENU_WEB_DIR) : defaultWebDir(),
    testApi: env.QRMENU_TEST_API === '1',
    logger: env.QRMENU_LOG !== '0',
    // the desktop app passes its own version, so an installer update is noticed
    version: env.QRMENU_APP_VERSION || SERVER_VERSION,
  };
}
