/**
 * The QR Menu server inside the desktop app. main.ts starts this file with the bundled
 * Node.js runtime (a separate process, so a crash never takes the tray app down) and
 * restarts it if it dies. It also runs on its own: `node app/server/server.cjs`.
 *
 * Messages to the tray app (Node IPC, process.send):
 *   { type: 'ready', port, ips, dataDir, version }
 *   { type: 'fatal', message }   the database cannot be opened (e.g. from a newer version): restarting will not help
 *   { type: 'error', message }   anything else (e.g. ports 80 and 8080 both busy): the tray app retries
 * Messages from the tray app:
 *   { type: 'stop' }  close the server cleanly (finish writes, close the database) and exit
 *   { type: 'ips' }   answer with { type: 'ips', ips } (WiFi changed)
 */
import { createServer, loadConfig } from '../../server-node/src/app.js';
import { lanAddresses } from '../../server-node/src/netinfo.js';

function send(message: Record<string, unknown>) {
  if (process.send && process.connected) process.send(message);
  else console.log('[qrmenu]', JSON.stringify(message));
}

async function main() {
  const config = loadConfig();
  let server: Awaited<ReturnType<typeof createServer>>;
  try {
    server = await createServer(config);
  } catch (err) {
    send({ type: 'fatal', message: (err as Error).message });
    console.error(err);
    process.exit(3);
  }
  const port = await server.listen();
  console.log(`[qrmenu] server ${config.version} listening on port ${port}, data ${config.dataDir}`);
  send({ type: 'ready', port, ips: lanAddresses(), dataDir: config.dataDir, version: config.version });

  let stopping = false;
  const stop = async (why: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[qrmenu] ${why}: closing server`);
    try {
      await server.close();
    } finally {
      process.exit(0);
    }
  };
  process.on('message', (data) => {
    const m = data as { type?: string } | null;
    if (m?.type === 'stop') void stop('stop requested');
    if (m?.type === 'ips') send({ type: 'ips', ips: lanAddresses() });
  });
  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));
  // the tray app went away without saying stop (killed by the installer, crash): close cleanly
  process.on('disconnect', () => void stop('tray app gone'));
}

main().catch((err) => {
  send({ type: 'error', message: (err as Error).message });
  console.error(err);
  process.exit(1);
});
