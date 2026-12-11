#!/usr/bin/env node
/** Start the Version B server: `node dist/index.js` (Phase 3 wraps this in the Electron tray app). */
import { createServer, loadConfig } from './app.js';
import { lanAddresses, baseUrlFor } from './netinfo.js';

async function main() {
  const config = loadConfig();
  const server = await createServer(config);
  const port = await server.listen();
  const ips = lanAddresses();
  console.log(`\nIronicXsoft QR Menu server ${config.version}`);
  console.log(`  data:    ${config.dataDir}`);
  console.log(`  web UI:  ${config.webDir ?? '(not built: run npm run build)'}`);
  console.log(`  local:   ${baseUrlFor('localhost', port)}/admin`);
  for (const ip of ips) console.log(`  network: ${baseUrlFor(ip, port)}   (phones: ${baseUrlFor(ip, port)}/ping)`);
  console.log('');

  const stop = async (signal: string) => {
    console.log(`\n${signal}: closing server...`);
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
