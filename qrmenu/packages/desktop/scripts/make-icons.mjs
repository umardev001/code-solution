/**
 * Makes the app and tray icons from packages/web/public/favicon.svg (run once; the results are committed):
 *   build/icon.png (512), build/icon.ico (16-256), build/tray.png (32), build/tray.ico (16, 20, 24, 32, 40, 48)
 * Usage: node scripts/make-icons.mjs
 */
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(join(root, '../server-node/package.json'));
const sharp = require('sharp');
const svg = readFileSync(join(root, '../web/public/favicon.svg'));

const png = (size) => sharp(svg, { density: Math.max(72, (72 * size) / 64) }).resize(size, size).png().toBuffer();

/** ICO with PNG entries (Windows Vista and later). */
function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, e);
    header.writeUInt8(size >= 256 ? 0 : size, e + 1);
    header.writeUInt8(0, e + 2);
    header.writeUInt8(0, e + 3);
    header.writeUInt16LE(1, e + 4);
    header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map((x) => x.data)]);
}

const sizes = async (list) => Promise.all(list.map(async (size) => ({ size, data: await png(size) })));
writeFileSync(join(root, 'build/icon.png'), await png(512));
writeFileSync(join(root, 'build/icon.ico'), ico(await sizes([16, 24, 32, 48, 64, 128, 256])));
writeFileSync(join(root, 'build/tray.png'), await png(32));
writeFileSync(join(root, 'build/tray.ico'), ico(await sizes([16, 20, 24, 32, 40, 48])));
console.log('icons written to build/');
