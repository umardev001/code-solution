/** Authenticated downloads: CSV reports and slip preview images (they need the staff token). */
import { API, ApiError, deviceId } from './api';

export async function fetchBlob(path: string, token: string, onHeaders?: (h: Headers) => void): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(API + path, { headers: { authorization: `Bearer ${token}`, 'x-device-id': deviceId() } });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check the WiFi.');
  }
  if (!res.ok) {
    let message = res.statusText;
    let code: ApiError['code'] = 'INTERNAL';
    try {
      const j = await res.json();
      message = j.error?.message ?? message;
      code = j.error?.code ?? code;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, code, message);
  }
  onHeaders?.(res.headers);
  return res.blob();
}

/** Save a file from the API (a CSV report for Excel, a backup). The name comes from the server (Content-Disposition) when not given. */
export async function downloadFile(path: string, token: string, filename?: string): Promise<string> {
  const blob = await fetchBlob(path, token, (h) => {
    filename ??= /filename="([^"]+)"/.exec(h.get('content-disposition') ?? '')?.[1];
  });
  filename ??= 'download';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return filename;
}
