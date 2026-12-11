/**
 * A fake ESC/POS LAN printer (TCP, like port 9100) for the print tests. It answers the
 * paper-status query (DLE EOT 4) and keeps every job it receives.
 * Against a server on another machine (Android host), set PRINTER_SINK_HOST to this
 * computer's LAN IP so the server can reach the fake printer.
 */
import { createServer, type Server, type Socket } from 'node:net';

const LISTEN_HOST = process.env.PRINTER_SINK_HOST ? '0.0.0.0' : '127.0.0.1';
export const SINK_HOST = process.env.PRINTER_SINK_HOST ?? '127.0.0.1';

export interface RasterInfo {
  width: number;
  height: number;
  cut: boolean;
  drawer: boolean;
}

/** Read back GS v 0 raster bands, GS V (cut) and ESC p (drawer) from a job. */
export function parseEscPos(buf: Buffer): RasterInfo {
  let i = 0;
  const r: RasterInfo = { width: 0, height: 0, cut: false, drawer: false };
  while (i < buf.length) {
    if (buf[i] === 0x1d && buf[i + 1] === 0x76 && buf[i + 2] === 0x30) {
      const xBytes = buf[i + 4] | (buf[i + 5] << 8);
      const rows = buf[i + 6] | (buf[i + 7] << 8);
      r.width = xBytes * 8;
      r.height += rows;
      i += 8 + xBytes * rows;
    } else if (buf[i] === 0x1d && buf[i + 1] === 0x56) {
      r.cut = true;
      i += 3;
    } else if (buf[i] === 0x1b && buf[i + 1] === 0x70) {
      r.drawer = true;
      i += 5;
    } else i++;
  }
  return r;
}

export class PrinterSink {
  readonly jobs: Buffer[] = [];
  /** answer the status query with "paper end" */
  paperOut = false;
  private waiters: { n: number; resolve: () => void }[] = [];
  private constructor(
    private server: Server,
    readonly port: number,
  ) {}

  get address(): string {
    return `${SINK_HOST}:${this.port}`;
  }

  static async start(port = 0): Promise<PrinterSink> {
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, LISTEN_HOST, () => resolve());
    });
    const sink = new PrinterSink(server, (server.address() as { port: number }).port);
    server.on('connection', (s) => sink.onConnection(s));
    return sink;
  }

  private onConnection(s: Socket): void {
    const chunks: Buffer[] = [];
    let answered = false;
    s.on('data', (d) => {
      chunks.push(d);
      const all = Buffer.concat(chunks);
      if (!answered && all.length >= 3 && all[0] === 0x10 && all[1] === 0x04 && all[2] === 0x04) {
        answered = true;
        s.write(Buffer.from([this.paperOut ? 0x72 : 0x12]));
        if (this.paperOut) s.end();
      }
    });
    s.on('end', () => {
      let all = Buffer.concat(chunks);
      if (all[0] === 0x10 && all[1] === 0x04 && all[2] === 0x04) all = all.subarray(3);
      if (all.length > 0 && !this.paperOut) {
        this.jobs.push(all);
        for (const w of [...this.waiters]) {
          if (this.jobs.length >= w.n) {
            this.waiters.splice(this.waiters.indexOf(w), 1);
            w.resolve();
          }
        }
      }
      s.end();
    });
    s.on('error', () => undefined);
  }

  /** Wait until at least n jobs arrived. */
  waitForJobs(n: number, timeoutMs = 5000): Promise<Buffer[]> {
    if (this.jobs.length >= n) return Promise.resolve(this.jobs);
    return new Promise((resolve, reject) => {
      const w = { n, resolve: () => resolve(this.jobs) };
      this.waiters.push(w);
      setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) {
          this.waiters.splice(i, 1);
          reject(new Error(`printer sink: expected ${n} job(s), got ${this.jobs.length} within ${timeoutMs} ms`));
        }
      }, timeoutMs);
    });
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}

/** A port with nothing listening (a printer that is switched off). */
export async function deadPort(): Promise<number> {
  const s = await PrinterSink.start();
  const p = s.port;
  await s.close();
  return p;
}
