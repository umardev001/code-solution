import QRCode from 'qrcode';

/** QR code as an inline SVG string (works offline, prints sharp at any size). */
export async function qrSvg(text: string): Promise<string> {
  return QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, color: { dark: '#000000', light: '#ffffff' } });
}
