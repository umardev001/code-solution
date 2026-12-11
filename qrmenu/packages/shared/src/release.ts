/**
 * Update feed (spec "Selling → Updates"): when the server has internet it reads this JSON file
 * from your website and the Admin shows "New version available". Nothing is downloaded or
 * installed by itself: the owner downloads the new installer / APK, which makes a backup first.
 *
 * Put the address of YOUR file here (or set QRMENU_UPDATE_URL on the PC server). Empty = no check.
 * The file (see docs/pilot/latest.json):
 *   { "version": "1.0.1", "released": "2027-01-15", "notes_en": "...", "notes_ur": "...",
 *     "url_pc": "https://.../IronicXsoft-QRMenu-Setup-1.0.1.exe", "url_android": "https://.../QRMenu-Server-1.0.1.apk" }
 */
export const UPDATE_FEED_URL = '';

/** how long a checked feed is trusted before the server asks again */
export const UPDATE_CHECK_HOURS = 6;

/** "1.2.3" > "1.2.3-rc.1" > "1.2.2". Not a version: null. */
export function compareVersions(a: string, b: string): number | null {
  const parse = (v: string) => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v.trim());
    return m ? { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null } : null;
  };
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] < y.n[i] ? -1 : 1;
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  const px = x.pre.split('.');
  const py = y.pre.split('.');
  for (let i = 0; i < Math.max(px.length, py.length); i++) {
    if (px[i] === undefined) return -1;
    if (py[i] === undefined) return 1;
    const nx = /^\d+$/.test(px[i]) ? Number(px[i]) : null;
    const ny = /^\d+$/.test(py[i]) ? Number(py[i]) : null;
    if (nx !== null && ny !== null) {
      if (nx !== ny) return nx < ny ? -1 : 1;
    } else if (px[i] !== py[i]) return px[i] < py[i] ? -1 : 1;
  }
  return 0;
}
