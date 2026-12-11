/**
 * Starts the Node server (Version B) with the test API enabled, unless API_BASE_URL is set.
 * To run the same contract tests against another server (e.g. the Android host in a
 * debug build): API_BASE_URL=http://192.168.1.20:8080 npm run test:contract
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    baseUrl: string;
    hitsDir: string;
  }
}

export default async function setup(project: TestProject) {
  const hitsDir = mkdtempSync(join(tmpdir(), 'qrmenu-hits-'));
  project.provide('hitsDir', hitsDir);
  let close: (() => Promise<void>) | null = null;
  let dataDir: string | null = null;
  if (process.env.API_BASE_URL) {
    project.provide('baseUrl', process.env.API_BASE_URL.replace(/\/+$/, ''));
  } else {
    const { createServer } = await import('@qrmenu/server-node/src/app');
    dataDir = mkdtempSync(join(tmpdir(), 'qrmenu-contract-'));
    const server = await createServer({ dataDir, port: 0, host: '127.0.0.1', testApi: true, logger: false, webDir: null });
    const port = await server.listen();
    project.provide('baseUrl', `http://127.0.0.1:${port}`);
    close = () => server.close();
  }
  return async () => {
    if (close) await close();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    rmSync(hitsDir, { recursive: true, force: true });
  };
}
