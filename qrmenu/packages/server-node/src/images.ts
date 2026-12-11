/**
 * Photo upload rules (spec Sections 7, 8, 11): only JPG/PNG/WebP, max 1 MB in,
 * re-encoded by the server (strips anything hidden in the file), max 800 px, ~150 KB.
 */
import sharp from 'sharp';
import { LIMITS } from '@qrmenu/shared';
import { ApiError } from './errors.js';

const ALLOWED = new Set(['jpeg', 'png', 'webp']);

export interface ProcessedImage {
  data: Buffer;
  width: number;
  height: number;
  ext: 'jpg' | 'png';
}

async function checkInput(input: Buffer): Promise<void> {
  if (!Buffer.isBuffer(input) || input.length === 0) throw new ApiError('VALIDATION_ERROR', 'Image body is empty');
  if (input.length > LIMITS.imageMaxBytes) throw new ApiError('PAYLOAD_TOO_LARGE', 'Image must be 1 MB or smaller');
  let format: string | undefined;
  try {
    format = (await sharp(input).metadata()).format;
  } catch {
    throw new ApiError('UNSUPPORTED_MEDIA_TYPE', 'Only JPG, PNG or WebP images are allowed');
  }
  if (!format || !ALLOWED.has(format)) throw new ApiError('UNSUPPORTED_MEDIA_TYPE', 'Only JPG, PNG or WebP images are allowed');
}

/** Menu item photo -> JPEG, max 800x800; quality (then size) lowered until <= ~150 KB. */
export async function processItemImage(input: Buffer): Promise<ProcessedImage> {
  await checkInput(input);
  let quality = 82;
  let maxPx: number = LIMITS.imageMaxPx;
  for (;;) {
    const { data, info } = await sharp(input)
      .rotate()
      .resize({ width: maxPx, height: maxPx, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    if (data.length <= LIMITS.imageTargetBytes || maxPx <= 320) {
      return { data, width: info.width, height: info.height, ext: 'jpg' };
    }
    if (quality > 50) quality -= 10;
    else maxPx = Math.round(maxPx * 0.8);
  }
}

/** Logo -> PNG (keeps transparency), max 400 px. */
export async function processLogo(input: Buffer): Promise<ProcessedImage> {
  await checkInput(input);
  const { data, info } = await sharp(input)
    .rotate()
    .resize({ width: 400, height: 400, fit: 'inside', withoutEnlargement: true })
    .png({ compressionLevel: 9, palette: true })
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, ext: 'png' };
}
