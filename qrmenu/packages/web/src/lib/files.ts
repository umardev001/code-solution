/** Authenticated downloads: CSV reports and slip preview images (they need the staff token). */
import { API, ApiError, deviceId } from './api';

export async function fetchBlob(path: string, token: string): Promise<Blob> {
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
  return res.blob();
}

/** Save a file from the API, e.g. a CSV report for Excel. */
export async function downloadFile(path: string, token: string, filename: string): Promise<void> {
  const url = URL.createObjectURL(await fetchBlob(path, token));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
