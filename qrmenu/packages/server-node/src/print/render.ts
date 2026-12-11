/**
 * SlipDoc -> 1-bit bitmap the width of the paper (58 mm = 384 dots, 80 mm = 576 dots).
 * Text is shaped by Pango (inside sharp/libvips) with the bundled Poppins and Noto
 * Nastaliq Urdu fonts, so Urdu joins correctly and mixed Urdu/English lines work.
 */
import { join } from 'node:path';
import sharp from 'sharp';
import { PAPER_DOTS, type SlipBlock, type SlipDoc } from '@qrmenu/shared';
import { FONT_FILES, fontsDir, LATIN_FAMILY, URDU_FAMILY } from './fonts.js';

/** 1 byte per pixel, 1 = black. */
export interface Bitmap {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface RenderOptions {
  /** absolute path of the restaurant logo (for { t: 'logo' }) */
  logoPath?: string | null;
}

/** Latin font size in dots (203 dpi). Urdu is drawn a little bigger: Nastaliq looks small at the same size. */
const SIZE_PX = { sm: 20, md: 24, lg: 30, xl: 42 } as const;
const URDU_SCALE = 1.12;
const PAD_X = 6;
const COL_GAP = 6;
const BLOCK_GAP = 2;

let fontsReady: Promise<void> | null = null;

/** Load the TTF files into Pango once (each fontfile is registered for the whole process). */
export function ensureFonts(): Promise<void> {
  fontsReady ??= (async () => {
    const dir = fontsDir();
    for (const f of Object.values(FONT_FILES)) {
      await sharp({ text: { text: '.', fontfile: join(dir, f), font: `${LATIN_FAMILY} 8` } }).raw().toBuffer();
    }
  })();
  return fontsReady;
}

const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
const NEUTRAL = /[\s0-9.,:;!?()[\]{}\-+/\\*#%&'"@=_|~^`<>،؛؟۔٫٬]/;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Split text into Urdu and Latin runs; neutral characters (digits, spaces, punctuation) stay with the run they are in. */
export function scriptRuns(text: string): { urdu: boolean; text: string }[] {
  const runs: { urdu: boolean; text: string }[] = [];
  let cur: { urdu: boolean; text: string } | null = null;
  let pending = '';
  for (const ch of text) {
    if (NEUTRAL.test(ch)) {
      if (cur) cur.text += ch;
      else pending += ch;
      continue;
    }
    const urdu = ARABIC.test(ch);
    if (!cur || cur.urdu !== urdu) {
      cur = { urdu, text: pending + ch };
      pending = '';
      runs.push(cur);
    } else {
      cur.text += ch;
    }
  }
  if (pending) runs.push({ urdu: false, text: pending });
  return runs;
}

export function startsWithUrdu(text: string): boolean {
  for (const ch of text) {
    if (NEUTRAL.test(ch)) continue;
    return ARABIC.test(ch);
  }
  return false;
}

function markup(text: string, size: keyof typeof SIZE_PX, bold: boolean): string {
  const px = SIZE_PX[size];
  return scriptRuns(text)
    .map((r) => {
      const family = r.urdu ? URDU_FAMILY : LATIN_FAMILY;
      const pt = Math.round((r.urdu ? px * URDU_SCALE : px) * 1024);
      return `<span font_family="${family}" size="${pt}"${bold ? ' weight="bold"' : ''}>${esc(r.text)}</span>`;
    })
    .join('');
}

const empty = (width: number, height: number): Bitmap => ({ width, height, data: new Uint8Array(width * height) });

/** Render text wrapped to maxWidth; returns a bitmap cropped to the text (or empty). */
async function textBitmap(text: string, maxWidth: number, size: keyof typeof SIZE_PX, bold: boolean, align: 'left' | 'center' | 'right'): Promise<Bitmap> {
  if (!text.trim() || maxWidth < 8) return empty(Math.max(1, maxWidth), 0);
  await ensureFonts();
  const { data, info } = await sharp({
    text: {
      text: markup(text, size, bold),
      width: maxWidth,
      dpi: 72,
      rgba: true,
      wrap: 'word-char',
      align: align === 'center' ? 'centre' : align,
    },
  })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const out = empty(w, h);
  const ch = info.channels;
  for (let i = 0, p = 0; i < w * h; i++, p += ch) out.data[i] = data[p + ch - 1] > 110 ? 1 : 0;
  return out;
}

function blit(dst: Bitmap, src: Bitmap, x: number, y: number, invert = false): void {
  for (let r = 0; r < src.height; r++) {
    const dy = y + r;
    if (dy < 0 || dy >= dst.height) continue;
    for (let c = 0; c < src.width; c++) {
      const dx = x + c;
      if (dx < 0 || dx >= dst.width) continue;
      const v = src.data[r * src.width + c];
      if (invert) {
        if (v) dst.data[dy * dst.width + dx] = 0;
      } else if (v) {
        dst.data[dy * dst.width + dx] = 1;
      }
    }
  }
}

function fill(dst: Bitmap, x: number, y: number, w: number, h: number): void {
  for (let r = y; r < y + h && r < dst.height; r++) dst.data.fill(1, r * dst.width + Math.max(0, x), r * dst.width + Math.min(dst.width, x + w));
}

function place(colWidth: number, w: number, align: 'left' | 'center' | 'right'): number {
  if (align === 'center') return Math.max(0, Math.floor((colWidth - w) / 2));
  if (align === 'right') return Math.max(0, colWidth - w);
  return 0;
}

async function logoBitmap(path: string, maxWidth: number): Promise<Bitmap> {
  const { data, info } = await sharp(path)
    .resize({ width: Math.floor(maxWidth * 0.6), height: 140, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  // Floyd-Steinberg dithering so photos/gradients still look right in black and white
  const w = info.width;
  const h = info.height;
  const px = Float32Array.from(data as Uint8Array);
  const out = empty(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const old = px[i];
      const black = old < 128;
      out.data[i] = black ? 1 : 0;
      const err = old - (black ? 0 : 255);
      if (x + 1 < w) px[i + 1] += (err * 7) / 16;
      if (y + 1 < h) {
        if (x > 0) px[i + w - 1] += (err * 3) / 16;
        px[i + w] += (err * 5) / 16;
        if (x + 1 < w) px[i + w + 1] += err / 16;
      }
    }
  }
  return out;
}

async function renderBlock(block: SlipBlock, width: number, opts: RenderOptions): Promise<Bitmap> {
  const inner = width - PAD_X * 2;
  switch (block.t) {
    case 'space':
      return empty(width, block.h);
    case 'line': {
      const style = block.style ?? 'solid';
      const h = style === 'double' ? 14 : 12;
      const bmp = empty(width, h);
      const drawLine = (y: number) => {
        for (let x = PAD_X; x < width - PAD_X; x++) {
          if (style === 'dashed' && x % 14 >= 8) continue;
          bmp.data[y * width + x] = 1;
          bmp.data[(y + 1) * width + x] = 1;
        }
      };
      if (style === 'double') {
        drawLine(4);
        drawLine(8);
      } else drawLine(5);
      return bmp;
    }
    case 'logo': {
      if (!opts.logoPath) return empty(width, 0);
      try {
        const logo = await logoBitmap(opts.logoPath, inner);
        const bmp = empty(width, logo.height + 6);
        blit(bmp, logo, place(width, logo.width, 'center'), 0);
        return bmp;
      } catch {
        return empty(width, 0); // a broken logo must never stop a bill
      }
    }
    case 'text': {
      const size = block.size ?? 'md';
      const align = block.align ?? (startsWithUrdu(block.text) ? 'right' : 'left');
      const padIn = block.invert ? 6 : 0;
      const txt = await textBitmap(block.text, inner - padIn * 2, size, !!block.bold, align);
      if (txt.height === 0) return empty(width, 0);
      const padY = block.invert ? 4 : 0;
      const bmp = empty(width, txt.height + padY * 2);
      if (block.invert) fill(bmp, PAD_X, 0, inner, bmp.height);
      blit(bmp, txt, PAD_X + padIn + place(inner - padIn * 2, txt.width, align), padY, !!block.invert);
      return bmp;
    }
    case 'row': {
      const size = block.size ?? 'md';
      const parts = await Promise.all(
        block.cols.map(async (c, i) => {
          const colW = Math.floor(inner * c.w) - (i < block.cols.length - 1 ? COL_GAP : 0);
          const align = c.align ?? (startsWithUrdu(c.text) ? 'right' : 'left');
          return { colW, align, bmp: await textBitmap(c.text, colW, size, !!block.bold, align) };
        }),
      );
      const h = Math.max(0, ...parts.map((p) => p.bmp.height));
      const bmp = empty(width, h);
      let x = PAD_X;
      block.cols.forEach((c, i) => {
        const p = parts[i];
        blit(bmp, p.bmp, x + place(p.colW, p.bmp.width, p.align), 0);
        x += Math.floor(inner * c.w);
      });
      return bmp;
    }
  }
}

/** Render a whole slip. */
export async function renderSlip(slip: SlipDoc, opts: RenderOptions = {}): Promise<Bitmap> {
  const width = PAPER_DOTS[slip.paper];
  const parts: Bitmap[] = [];
  for (const block of slip.blocks) parts.push(await renderBlock(block, width, opts));
  const top = 8;
  const bottom = 16;
  const height = top + bottom + parts.reduce((s, p) => s + (p.height > 0 ? p.height + BLOCK_GAP : 0), 0);
  const out = empty(width, slip.blocks.length === 0 ? 0 : height);
  let y = top;
  for (const p of parts) {
    if (p.height === 0) continue;
    blit(out, p, 0, y);
    y += p.height + BLOCK_GAP;
  }
  return out;
}

/** Black/white PNG of a bitmap (admin preview: exactly what goes to the printer). */
export async function bitmapToPng(bmp: Bitmap): Promise<Buffer> {
  if (bmp.height === 0) bmp = empty(bmp.width, 1);
  const grey = Buffer.alloc(bmp.width * bmp.height);
  for (let i = 0; i < grey.length; i++) grey[i] = bmp.data[i] ? 0 : 255;
  return sharp(grey, { raw: { width: bmp.width, height: bmp.height, channels: 1 } })
    .png({ palette: true, colours: 2, compressionLevel: 9 })
    .toBuffer();
}
