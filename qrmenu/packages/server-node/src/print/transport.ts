/**
 * Sending ESC/POS bytes to a printer (spec Section 12):
 *  - lan: raw TCP, port 9100 by default (best for Version B)
 *  - usb: Windows spooler in RAW mode (printer name as shown in Windows), or a device path (/dev/usb/lp0, \\.\COM3)
 *  - bluetooth: only on the Android host (Version A)
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { appendFile, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STATUS_PAPER, paperStatus } from './escpos.js';

export class PrintError extends Error {
  /** permanent = retrying will never help (e.g. unsupported connection) */
  constructor(
    message: string,
    readonly permanent = false,
  ) {
    super(message);
  }
}

export interface PrinterTarget {
  connection: 'lan' | 'usb' | 'bluetooth';
  address: string;
}

export interface SendOptions {
  connectTimeoutMs?: number;
  ioTimeoutMs?: number;
  /** wait this long for the paper-status reply (printers that do not answer are printed to anyway) */
  statusTimeoutMs?: number;
}

export async function sendToPrinter(target: PrinterTarget, data: Buffer, opts: SendOptions = {}): Promise<void> {
  if (target.connection === 'lan') return sendLan(target.address, data, opts);
  if (target.connection === 'usb') return sendUsb(target.address, data);
  throw new PrintError('Bluetooth printers work with the Android host app (Version A). On Windows, pair the printer, add it as a Windows printer and choose USB here.', true);
}

export function parseLanAddress(address: string): { host: string; port: number } {
  const m = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(address.trim());
  if (!m) throw new PrintError(`Bad printer address "${address}"`, true);
  return { host: m[1], port: m[2] ? Number(m[2]) : 9100 };
}

function lanMessage(err: NodeJS.ErrnoException, host: string, port: number): string {
  switch (err.code) {
    case 'ECONNREFUSED':
      return `Printer ${host}:${port} refused the connection (is it a printer? port 9100?)`;
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
    case 'ETIMEDOUT':
    case 'ECONNTIMEOUT':
      return `Printer ${host}:${port} not reachable: is it on and on the same WiFi/LAN?`;
    case 'ENOTFOUND':
      return `Printer address ${host} not found`;
    case 'ECONNRESET':
    case 'EPIPE':
      return `Printer ${host}:${port} closed the connection while printing`;
    default:
      return `Printer ${host}:${port}: ${err.message}`;
  }
}

function sendLan(address: string, data: Buffer, opts: SendOptions): Promise<void> {
  const { host, port } = parseLanAddress(address);
  const connectTimeout = opts.connectTimeoutMs ?? 3000;
  const ioTimeout = opts.ioTimeoutMs ?? 15000;
  const statusTimeout = opts.statusTimeoutMs ?? 500;
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let phase: 'connect' | 'status' | 'write' | 'closing' = 'connect';
    const socket = connect({ host, port });
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(statusTimer);
      socket.destroy();
      if (err) reject(err);
      else resolve();
    };
    let timer = setTimeout(() => done(lanErr({ code: 'ETIMEDOUT', message: 'timeout' } as NodeJS.ErrnoException)), connectTimeout);
    let statusTimer: NodeJS.Timeout | undefined;
    const lanErr = (e: NodeJS.ErrnoException) => new PrintError(lanMessage(e, host, port));

    const write = () => {
      if (phase !== 'status') return;
      phase = 'write';
      clearTimeout(statusTimer);
      clearTimeout(timer);
      timer = setTimeout(() => done(new PrintError(`Printer ${host}:${port} stopped answering while printing`)), ioTimeout);
      socket.end(data, () => {
        phase = 'closing';
        // most printers close after the data; do not wait long if one keeps the line open
        clearTimeout(timer);
        timer = setTimeout(() => done(), 1500);
      });
    };

    socket.once('connect', () => {
      phase = 'status';
      clearTimeout(timer);
      socket.write(STATUS_PAPER);
      statusTimer = setTimeout(write, statusTimeout);
    });
    socket.on('data', (buf) => {
      if (phase !== 'status' || buf.length === 0) return;
      const st = paperStatus(buf[buf.length - 1]);
      if (st === 'out') return done(new PrintError(`Printer ${host}:${port}: paper khatam (paper out)`));
      write();
    });
    socket.on('error', (e: NodeJS.ErrnoException) => {
      if (phase === 'closing') return done();
      done(lanErr(e));
    });
    socket.on('close', () => {
      if (phase === 'closing') return done();
      if (!settled && phase !== 'connect') done(new PrintError(`Printer ${host}:${port} closed the connection`));
    });
  });
}

// ---------------- USB / Windows spooler ----------------
const RAW_PRINT_PS1 = String.raw`param([string]$Printer, [string]$File)
$ErrorActionPreference = 'Stop'
$src = @"
using System;
using System.Runtime.InteropServices;
public class QrMenuRawPrint {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO { [MarshalAs(UnmanagedType.LPWStr)] public string pDocName; [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile; [MarshalAs(UnmanagedType.LPWStr)] public string pDataType; }
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool OpenPrinter(string name, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool StartDocPrinter(IntPtr h, int level, [In] DOCINFO di);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool WritePrinter(IntPtr h, byte[] buf, int count, out int written);
  public static void Send(string printer, byte[] data) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw new Exception("Windows printer not found: " + printer);
    try {
      DOCINFO di = new DOCINFO(); di.pDocName = "IronicXsoft QR Menu"; di.pDataType = "RAW";
      if (!StartDocPrinter(h, 1, di)) throw new Exception("StartDocPrinter failed: " + Marshal.GetLastWin32Error());
      try {
        StartPagePrinter(h);
        int written;
        if (!WritePrinter(h, data, data.Length, out written) || written != data.Length) throw new Exception("WritePrinter failed: " + Marshal.GetLastWin32Error());
        EndPagePrinter(h);
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
  }
}
"@
Add-Type -TypeDefinition $src
[QrMenuRawPrint]::Send($Printer, [System.IO.File]::ReadAllBytes($File))
`;

let psDir: string | null = null;

function isDevicePath(address: string): boolean {
  // /dev/usb/lp0, \\.\COM3, LPT1, COM3, or a plain file path such as C:\print\out.bin
  return address.startsWith('/') || address.startsWith('\\\\.\\') || /^(LPT\d|COM\d+)$/i.test(address) || /^[A-Za-z]:[\\/]/.test(address);
}

async function sendUsb(address: string, data: Buffer): Promise<void> {
  const a = address.trim();
  if (isDevicePath(a) || process.platform !== 'win32') {
    try {
      // append: a device ignores it, a plain file (tests) collects every job
      await appendFile(a, data);
    } catch (e) {
      throw new PrintError(`USB printer ${a}: ${(e as Error).message}`);
    }
    return;
  }
  psDir ??= mkdtempSync(join(tmpdir(), 'qrmenu-print-'));
  const script = join(psDir, 'raw-print.ps1');
  writeFileSync(script, RAW_PRINT_PS1);
  const file = join(psDir, `job-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`);
  await writeFile(file, data);
  try {
    await new Promise<void>((resolve, reject) => {
      const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Printer', a, '-File', file], { windowsHide: true });
      let err = '';
      ps.stderr.on('data', (d) => (err += String(d)));
      const t = setTimeout(() => {
        ps.kill();
        reject(new PrintError(`Windows printer "${a}" did not answer`));
      }, 30_000);
      ps.on('error', (e) => {
        clearTimeout(t);
        reject(new PrintError(`Could not start PowerShell: ${e.message}`));
      });
      ps.on('close', (code) => {
        clearTimeout(t);
        if (code === 0) resolve();
        else reject(new PrintError(`Windows printer "${a}": ${err.trim().split('\n').pop() ?? `exit ${code}`}`));
      });
    });
  } finally {
    await rm(file, { force: true });
  }
}
