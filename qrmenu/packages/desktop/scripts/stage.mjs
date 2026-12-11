/**
 * Builds packages/desktop/app: the folder electron-builder packs into the installer.
 *
 *   app/main.cjs           tray app (src/main.ts, bundled)
 *   app/server/server.cjs  QR Menu server (src/server-entry.ts + server-node + shared, bundled)
 *   app/web/               built packages/web
 *   app/fonts/             slip fonts (Urdu printing)
 *   app/static/, icons/    status page and icons
 *   app/runtime/qrmenu-node[.exe]  the Node.js runtime that runs the server (a copy of the Node
 *                          running this script: Node 22 on the build PC, same OS and CPU)
 *   app/node_modules/      only the native modules: better-sqlite3, sharp (normal Node builds)
 *
 * Run `npm run build` in the qrmenu folder first. Usage: node scripts/stage.mjs [--no-install]
 */
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const pkgs = join(root, '..');
const app = join(root, 'app');
const json = (p) => JSON.parse(readFileSync(p, 'utf8'));

for (const need of [join(pkgs, 'shared/dist/index.js'), join(pkgs, 'web/dist/index.html')]) {
  if (!existsSync(need)) {
    console.error(`Missing ${need}\nRun "npm run build" in the qrmenu folder first.`);
    process.exit(1);
  }
}

rmSync(app, { recursive: true, force: true });
mkdirSync(join(app, 'server'), { recursive: true });

const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', sourcemap: false, legalComments: 'none', logLevel: 'warning' };
await build({ ...common, entryPoints: [join(root, 'src/main.ts')], outfile: join(app, 'main.cjs'), external: ['electron'] });
await build({
  ...common,
  entryPoints: [join(root, 'src/server-entry.ts')],
  outfile: join(app, 'server/server.cjs'),
  // native modules stay real files; ws's optional speed-ups are not installed
  external: ['better-sqlite3', 'sharp', 'bufferutil', 'utf-8-validate'],
  define: { 'import.meta.url': '__qrmenuImportMetaUrl' },
  banner: { js: "const __qrmenuImportMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
});

cpSync(join(pkgs, 'web/dist'), join(app, 'web'), { recursive: true });
cpSync(join(pkgs, 'server-node/assets/fonts'), join(app, 'fonts'), { recursive: true });
cpSync(join(root, 'static'), join(app, 'static'), { recursive: true });
mkdirSync(join(app, 'icons'));
for (const f of ['icon.png', 'tray.png', 'tray.ico']) cpSync(join(root, 'build', f), join(app, 'icons', f));
mkdirSync(join(app, 'runtime'));
const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor < 20) throw new Error(`Node ${process.versions.node} is too old: build with Node 22`);
cpSync(process.execPath, join(app, 'runtime', process.platform === 'win32' ? 'qrmenu-node.exe' : 'qrmenu-node'));

const desktop = json(join(root, 'package.json'));
// the versions the server is tested with (resolved like the server resolves them)
const fromServer = createRequire(join(pkgs, 'server-node/package.json'));
const installed = (name) => {
  // walk up from the package's main file to its package.json (sharp does not export ./package.json)
  let dir = dirname(fromServer.resolve(name));
  while (!existsSync(join(dir, 'package.json')) || json(join(dir, 'package.json')).name !== name) dir = dirname(dir);
  return json(join(dir, 'package.json')).version;
};
writeFileSync(
  join(app, 'package.json'),
  JSON.stringify(
    {
      name: 'ironicxsoft-qrmenu',
      productName: desktop.productName,
      version: desktop.version,
      description: desktop.description,
      author: desktop.author,
      license: desktop.license,
      main: 'main.cjs',
      dependencies: { 'better-sqlite3': installed('better-sqlite3'), sharp: installed('sharp') },
    },
    null,
    2,
  ) + '\n',
);

if (!process.argv.includes('--no-install')) {
  execSync('npm install --omit=dev --no-audit --no-fund --no-package-lock', { cwd: app, stdio: 'inherit' });
}
console.log(`staged ${app}`);
