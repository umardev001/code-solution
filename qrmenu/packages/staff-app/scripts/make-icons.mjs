/**
 * Brand icons and splash screens for the Android project (run once; results are committed):
 * launcher icons (normal, round, adaptive foreground), splash.png in every size, www/icon.png.
 * Source: packages/web/public/favicon.svg. Usage: node scripts/make-icons.mjs
 */
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sharp = createRequire(join(root, '../server-node/package.json'))('sharp');
const res = join(root, 'android/app/src/main/res');
const svg = readFileSync(join(root, '../web/public/favicon.svg'), 'utf8');
const BRAND = '#7c2d12';
const DARK = '#1c1917';
const glyph = svg.replace(/^.*?<rect[^>]*\/>/s, '').replace(/<\/svg>\s*$/, ''); // the QR paths without the tile

const render = (s, size) => sharp(Buffer.from(s), { density: 600 }).resize(size, size).png().toBuffer();
const round = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="32" fill="${BRAND}"/><g transform="translate(4.8 4.8) scale(0.85)">${glyph}</g></svg>`;
const s = 1.25;
const foreground = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108"><g transform="translate(${54 - 32 * s} ${54 - 32 * s}) scale(${s})">${glyph}</g></svg>`;

const dens = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
for (const [d, k] of Object.entries(dens)) {
  writeFileSync(join(res, `mipmap-${d}/ic_launcher.png`), await render(svg, 48 * k));
  writeFileSync(join(res, `mipmap-${d}/ic_launcher_round.png`), await render(round, 48 * k));
  writeFileSync(join(res, `mipmap-${d}/ic_launcher_foreground.png`), await render(foreground, 108 * k));
}
writeFileSync(join(res, 'values/ic_launcher_background.xml'), `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${BRAND.toUpperCase()}</color>\n</resources>\n`);

// splash: the icon in the middle of a dark screen, in every size the template has
for (const dir of readdirSync(res).filter((x) => x === 'drawable' || x.startsWith('drawable-port') || x.startsWith('drawable-land'))) {
  const file = join(res, dir, 'splash.png');
  let meta;
  try {
    meta = await sharp(file).metadata();
  } catch {
    continue;
  }
  const icon = Math.round(Math.min(meta.width, meta.height) * 0.28);
  const png = await sharp({ create: { width: meta.width, height: meta.height, channels: 4, background: DARK } })
    .composite([{ input: await render(svg, icon), gravity: 'center' }])
    .png()
    .toBuffer();
  writeFileSync(file, png);
}
writeFileSync(join(root, 'www/icon.png'), await render(svg, 192));
console.log('icons and splash screens written');
