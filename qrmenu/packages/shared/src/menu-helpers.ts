/** Small business rules shared by the server and the web UI. */
import type { Role } from './permissions.js';

export type Lang = 'en' | 'ur';

/** Max total quantity in one QR order (spec Section 11). */
export const MAX_ITEMS_PER_ORDER = 30;

/** Labels an item can carry on the menu. */
export const ITEM_TAGS = ['spicy', 'new', 'popular', 'veg', 'chef_special'] as const;
export type OrderStatus = 'pending_approval' | 'new' | 'preparing' | 'ready' | 'served' | 'rejected' | 'cancelled';

/** Pick the Urdu name when asked for and present, else English. */
export function pickLang(en: string, ur: string | null | undefined, lang: Lang): string {
  if (lang === 'ur' && ur && ur.trim()) return ur;
  return en;
}

/** Statuses an order is still "active" in (kitchen / waiter still has work). */
export const ACTIVE_ORDER_STATUSES: readonly OrderStatus[] = ['pending_approval', 'new', 'preparing', 'ready'];
/** Statuses that count on the bill. */
export const BILLABLE_ORDER_STATUSES: readonly OrderStatus[] = ['new', 'preparing', 'ready', 'served'];
export const KITCHEN_STATUSES: readonly OrderStatus[] = ['new', 'preparing', 'ready'];

/**
 * Allowed status changes through PATCH /orders/:id/status.
 * (approve / reject / cancel have their own endpoints)
 */
export const STATUS_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  pending_approval: [],
  new: ['preparing', 'ready'],
  preparing: ['ready'],
  ready: ['served', 'preparing'],
  served: [],
  rejected: [],
  cancelled: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return STATUS_TRANSITIONS[from].includes(to);
}

/** Section 5: cashier can cancel until "new", after "preparing" only manager/owner. */
export function canCancel(role: Role, status: OrderStatus): boolean {
  if (status === 'pending_approval' || status === 'new') return role === 'owner' || role === 'manager' || role === 'cashier';
  if (status === 'preparing' || status === 'ready') return role === 'owner' || role === 'manager';
  return false;
}

/** Kitchen timer colour: 10 min yellow, 20 min red. */
export function kitchenTimerLevel(elapsedMs: number): 'normal' | 'warning' | 'late' {
  if (elapsedMs >= 20 * 60 * 1000) return 'late';
  if (elapsedMs >= 10 * 60 * 1000) return 'warning';
  return 'normal';
}

function escapeWifi(v: string): string {
  return v.replace(/([\\;,:"])/g, '\\$1');
}

/** WiFi join QR payload: WIFI:T:WPA;S:<name>;P:<password>;; */
export function wifiQrString(ssid: string, password: string, type: 'WPA' | 'WEP' | 'nopass'): string | null {
  if (!ssid.trim()) return null;
  if (type === 'nopass' || !password) return `WIFI:T:nopass;S:${escapeWifi(ssid)};;`;
  return `WIFI:T:${type};S:${escapeWifi(ssid)};P:${escapeWifi(password)};;`;
}

/** Menu QR link: http://192.168.1.10/t/5?k=<qr_token> */
export function menuUrl(serverUrl: string, tableLabel: string, qrToken: string): string {
  const base = serverUrl.replace(/\/+$/, '');
  return `${base}/t/${encodeURIComponent(tableLabel)}?k=${encodeURIComponent(qrToken)}`;
}
