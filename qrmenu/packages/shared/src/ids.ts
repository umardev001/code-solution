/** ULID ids (sortable by time) and random tokens. Works in Node 20+ and browsers. */

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TOKEN_ALPHABET = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

let lastTime = -1;
let lastRandom: number[] = [];

/** Monotonic ULID: 10 chars time + 16 chars randomness. */
export function ulid(now: number = Date.now()): string {
  let rand: number[];
  if (now === lastTime) {
    // increment previous randomness so ids stay strictly increasing within the same ms
    rand = lastRandom.slice();
    let i = rand.length - 1;
    while (i >= 0) {
      if (rand[i] < 31) { rand[i]++; break; }
      rand[i] = 0;
      i--;
    }
  } else {
    const bytes = randomBytes(16);
    rand = Array.from(bytes, (b) => b & 31);
  }
  lastTime = now;
  lastRandom = rand;

  let time = '';
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  return time + rand.map((r) => CROCKFORD[r]).join('');
}

/** Random token from an unambiguous alphabet (no 0/O/1/l/I). qr_token uses 16 chars. */
export function randomToken(length = 16): string {
  const out: string[] = [];
  // rejection sampling to avoid modulo bias
  const max = 256 - (256 % TOKEN_ALPHABET.length);
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      if (b < max) out.push(TOKEN_ALPHABET[b % TOKEN_ALPHABET.length]);
      if (out.length === length) break;
    }
  }
  return out.join('');
}

/** Short human code (e.g. session code shown to staff), uppercase, 4 chars by default. */
export function shortCode(length = 4): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const max = 256 - (256 % alphabet.length);
  const out: string[] = [];
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      if (b < max) out.push(alphabet[b % alphabet.length]);
      if (out.length === length) break;
    }
  }
  return out.join('');
}
