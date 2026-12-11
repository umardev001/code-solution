/**
 * ESC/POS encoding (spec Section 12): the slip bitmap is sent with GS v 0 (raster bit
 * image), then feed + cut (GS V), and the cash drawer is opened with ESC p.
 */
import type { Bitmap } from './render.js';

export const ESC = 0x1b;
export const GS = 0x1d;
export const DLE = 0x10;
export const EOT = 0x04;

/** ESC @: reset the printer. */
export const INIT = Buffer.from([ESC, 0x40]);
/** ESC d 4: feed 4 lines so the cut is below the last line. */
export const FEED = Buffer.from([ESC, 0x64, 0x04]);
/** GS V 1: partial cut (works on almost all 58/80 mm printers with a cutter). */
export const CUT = Buffer.from([GS, 0x56, 0x01]);
/** ESC p 0 25 250: pulse drawer pin 2 for 50 ms (cash drawer on the printer's RJ11 port). */
export const DRAWER = Buffer.from([ESC, 0x70, 0x00, 0x19, 0xfa]);
/** DLE EOT 4: real-time paper sensor status. */
export const STATUS_PAPER = Buffer.from([DLE, EOT, 0x04]);

/** Rows per GS v 0 command; small bands keep cheap printers' buffers happy. */
const BAND_ROWS = 240;

/** Pack the bitmap into GS v 0 commands (MSB = leftmost dot, 1 = black). */
export function rasterCommands(bmp: Bitmap): Buffer {
  const bytesPerRow = Math.ceil(bmp.width / 8);
  const chunks: Buffer[] = [];
  for (let y0 = 0; y0 < bmp.height; y0 += BAND_ROWS) {
    const rows = Math.min(BAND_ROWS, bmp.height - y0);
    const head = Buffer.from([GS, 0x76, 0x30, 0x00, bytesPerRow & 0xff, bytesPerRow >> 8, rows & 0xff, rows >> 8]);
    const body = Buffer.alloc(bytesPerRow * rows);
    for (let r = 0; r < rows; r++) {
      const src = (y0 + r) * bmp.width;
      for (let x = 0; x < bmp.width; x++) {
        if (bmp.data[src + x]) body[r * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
    chunks.push(head, body);
  }
  return Buffer.concat(chunks);
}

/** Complete job: init, raster, feed + cut, drawer. */
export function encodeJob(bmp: Bitmap, opts: { cut: boolean; drawer: boolean }): Buffer {
  const parts: Buffer[] = [INIT];
  if (bmp.height > 0) parts.push(rasterCommands(bmp));
  if (opts.cut) parts.push(FEED, CUT);
  if (opts.drawer) parts.push(DRAWER);
  return Buffer.concat(parts);
}

/** Paper sensor reply of DLE EOT 4: bits 5+6 = paper end, bits 2+3 = paper near end. */
export function paperStatus(byte: number): 'ok' | 'near_end' | 'out' {
  if ((byte & 0x60) === 0x60) return 'out';
  if ((byte & 0x0c) === 0x0c) return 'near_end';
  return 'ok';
}

export interface ParsedRaster {
  width: number;
  height: number;
  cut: boolean;
  drawer: boolean;
}

/** Read back a job's GS v 0 bands (used by tests and the fake printer). */
export function parseJob(buf: Buffer): ParsedRaster {
  let i = 0;
  let width = 0;
  let height = 0;
  let cut = false;
  let drawer = false;
  while (i < buf.length) {
    if (buf[i] === GS && buf[i + 1] === 0x76 && buf[i + 2] === 0x30) {
      const xBytes = buf[i + 4] | (buf[i + 5] << 8);
      const rows = buf[i + 6] | (buf[i + 7] << 8);
      width = xBytes * 8;
      height += rows;
      i += 8 + xBytes * rows;
    } else if (buf[i] === GS && buf[i + 1] === 0x56) {
      cut = true;
      i += 3;
    } else if (buf[i] === ESC && buf[i + 1] === 0x70) {
      drawer = true;
      i += 5;
    } else {
      i++;
    }
  }
  return { width, height, cut, drawer };
}
