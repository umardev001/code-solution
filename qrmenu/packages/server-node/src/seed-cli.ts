/** `npm run seed:demo` : load the demo restaurant (menu, 8 tables, 5 staff) into the data folder. */
import { createServer, loadConfig } from './app.js';
import { seedDemo, wipeData } from './seed.js';

const config = { ...loadConfig(), logger: false };
const force = process.argv.includes('--force');
const server = await createServer(config);
const hasMenu = (server.db.prepare('SELECT COUNT(*) n FROM categories').get() as { n: number }).n > 0;
if (hasMenu && !force) {
  console.log('Database already has a menu. Use --force to wipe everything and load the demo.');
} else {
  wipeData(server.ctx);
  const f = seedDemo(server.ctx);
  console.log(`Demo loaded into ${config.dataDir}`);
  console.log(`  ${f.categories.length} categories, ${f.items.length} items, ${f.tables.length} tables`);
  for (const u of f.users) console.log(`  ${u.role.padEnd(8)} ${u.name.padEnd(18)} PIN ${u.pin}`);
}
await server.close();
