/**
 * Fonts for printed slips. Thermal printers have no Urdu font, so slips are drawn as
 * images (spec Section 12) with these bundled TTF files (SIL Open Font License, see
 * assets/fonts/OFL-*.txt). No internet, no system fonts needed.
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export const FONT_FILES = {
  latin: 'Poppins-Regular.ttf',
  latinBold: 'Poppins-Bold.ttf',
  urdu: 'NotoNastaliqUrdu-Variable.ttf',
} as const;

export const LATIN_FAMILY = 'Poppins';
export const URDU_FAMILY = 'Noto Nastaliq Urdu';

/** Folder with the TTF files: QRMENU_FONTS_DIR, next to the code (src/ or dist/), or the Electron resources folder. */
export function fontsDir(env: NodeJS.ProcessEnv = process.env): string {
  const candidates = [
    env.QRMENU_FONTS_DIR,
    resolve(here, '../../assets/fonts'),
    resolve(here, '../assets/fonts'),
    (process as { resourcesPath?: string }).resourcesPath ? join((process as { resourcesPath?: string }).resourcesPath!, 'fonts') : undefined,
  ].filter((x): x is string => !!x);
  for (const c of candidates) if (existsSync(join(c, FONT_FILES.urdu))) return c;
  throw new Error(`Slip fonts not found (looked in: ${candidates.join(', ')})`);
}
