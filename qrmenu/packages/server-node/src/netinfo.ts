import { networkInterfaces } from 'node:os';

/** LAN IPv4 addresses of this PC (shown in admin, used for QR links). */
export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal) out.push(a.address);
    }
  }
  // private ranges first (192.168.x, 10.x, 172.16-31.x)
  const isPrivate = (ip: string) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
  return out.sort((a, b) => Number(isPrivate(b)) - Number(isPrivate(a)));
}

export function baseUrlFor(host: string, port: number): string {
  return port === 80 ? `http://${host}` : `http://${host}:${port}`;
}
