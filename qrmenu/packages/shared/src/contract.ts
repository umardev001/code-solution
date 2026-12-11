/**
 * The API contract (spec Section 7). Both servers (Node for Version B, Kotlin/Ktor
 * for Version A) must implement exactly these endpoints under `/api/v1`.
 * The Node server registers its routes by looping over this table, so the
 * contract, the role checks and the OpenAPI document can never drift apart.
 */
import { z } from 'zod';
import type { Permission } from './permissions.js';
import * as S from './schemas.js';
import { MAX_ITEMS_PER_ORDER } from './menu-helpers.js';

export const API_PREFIX = '/api/v1';
export const WS_PATH = '/ws';
export const API_VERSION = '1.0.0';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
/** none = anyone, customer = session token from /public/session/join, staff = PIN login token */
export type AuthKind = 'none' | 'customer' | 'staff';

export interface Endpoint {
  id: string;
  method: HttpMethod;
  /** path relative to /api/v1, params as :name */
  path: string;
  auth: AuthKind;
  /** staff needs ANY of these permissions (checked server-side) */
  permission?: Permission | readonly Permission[];
  /** who may call it, as written in the spec table */
  who: string;
  summary: string;
  query?: z.ZodType;
  body?: z.ZodType;
  /** request body is a raw image (image/jpeg, image/png, image/webp), max 1 MB */
  bodyKind?: 'json' | 'image';
  response: z.ZodType;
  /** success HTTP status */
  status?: number;
  /** spec phase the endpoint belongs to */
  phase: number;
  /** only enabled with QRMENU_TEST_API=1 (never in production builds) */
  testOnly?: boolean;
}

const TestResetResponseSchema = z.object({
  users: z.array(z.object({ id: S.Id, name: z.string(), role: S.RoleSchema, pin: z.string() })),
  tables: z.array(z.object({ id: S.Id, label: z.string(), qr_token: z.string() })),
  categories: z.array(z.object({ id: S.Id, name_en: z.string() })),
  items: z.array(z.object({ id: S.Id, name_en: z.string(), category_id: S.Id, base_price: S.Paisa, variant_ids: z.array(S.Id), addon_ids: z.array(S.Id) })),
});
export type TestFixture = z.infer<typeof TestResetResponseSchema>;
export { TestResetResponseSchema };

export const ENDPOINTS = [
  // ---- system ----
  { id: 'ping', method: 'GET', path: '/ping', auth: 'none', who: 'Anyone', summary: 'Network test: OK + server time (also served at /ping)', response: S.PingResponseSchema, phase: 1 },

  // ---- customer (public) ----
  { id: 'publicMenu', method: 'GET', path: '/public/menu', auth: 'none', who: 'Customer', summary: 'Restaurant info, categories, available items, variants, add-ons. Supports ETag / If-None-Match.', query: S.MenuQuerySchema, response: S.PublicMenuSchema, phase: 1 },
  { id: 'sessionJoin', method: 'POST', path: '/public/session/join', auth: 'none', who: 'Customer', summary: '{table, qr_token} -> session token valid only for this table + session', body: S.SessionJoinBodySchema, response: S.SessionJoinResponseSchema, phase: 1 },
  { id: 'publicOrderCreate', method: 'POST', path: '/public/orders', auth: 'customer', who: 'Customer', summary: 'Place an order. Prices always come from the database.', body: S.PublicOrderBodySchema, response: S.PublicOrderResponseSchema, status: 201, phase: 1 },
  { id: 'publicOrders', method: 'GET', path: '/public/orders', auth: 'customer', who: 'Customer', summary: 'Orders of this session and their status', response: S.PublicOrdersResponseSchema, phase: 1 },
  { id: 'publicCallCreate', method: 'POST', path: '/public/calls', auth: 'customer', who: 'Customer', summary: '{type: waiter | water | bill}', body: S.PublicCallBodySchema, response: S.PublicCallResponseSchema, status: 201, phase: 1 },

  // ---- staff auth ----
  { id: 'authStaff', method: 'GET', path: '/auth/staff', auth: 'none', who: 'Staff', summary: 'Names and roles for the PIN login screen', response: S.StaffListResponseSchema, phase: 1 },
  { id: 'authLogin', method: 'POST', path: '/auth/login', auth: 'none', who: 'Staff', summary: '{user_id, pin} -> token (12 hours). 5 wrong PINs lock the user for 5 minutes.', body: S.LoginBodySchema, response: S.LoginResponseSchema, phase: 1 },
  { id: 'authMe', method: 'GET', path: '/auth/me', auth: 'staff', who: 'Staff', summary: 'Current staff user and permissions', response: S.MeResponseSchema, phase: 1 },

  // ---- tables / orders (staff) ----
  { id: 'tablesList', method: 'GET', path: '/tables', auth: 'staff', permission: 'tables.view', who: 'Staff', summary: 'All tables, status, open session', response: S.TablesResponseSchema, phase: 1 },
  { id: 'ordersList', method: 'GET', path: '/orders', auth: 'staff', permission: 'orders.view', who: 'Staff', summary: 'Orders list. ?status=&day=&since= (since = reconnect catch-up)', query: S.OrdersQuerySchema, response: S.OrdersResponseSchema, phase: 1 },
  { id: 'orderCreate', method: 'POST', path: '/orders', auth: 'staff', permission: 'orders.create', who: 'Waiter, Cashier', summary: 'Manual order (customer without phone)', body: S.StaffOrderBodySchema, response: S.OrderResponseSchema, status: 201, phase: 1 },
  { id: 'orderGet', method: 'GET', path: '/orders/:id', auth: 'staff', permission: 'orders.view', who: 'Staff', summary: 'One order', response: S.OrderResponseSchema, phase: 1 },
  { id: 'orderApprove', method: 'POST', path: '/orders/:id/approve', auth: 'staff', permission: 'orders.approve', who: 'Waiter+', summary: 'Approve a pending QR order (goes to kitchen)', response: S.OrderResponseSchema, phase: 1 },
  { id: 'orderReject', method: 'POST', path: '/orders/:id/reject', auth: 'staff', permission: 'orders.approve', who: 'Waiter+', summary: 'Reject a pending order with a reason', body: S.ReasonBodySchema, response: S.OrderResponseSchema, phase: 1 },
  { id: 'orderStatus', method: 'PATCH', path: '/orders/:id/status', auth: 'staff', permission: ['orders.kitchen_status', 'orders.serve'], who: 'Kitchen, Waiter', summary: 'preparing / ready (kitchen) or served (waiter)', body: S.OrderStatusBodySchema, response: S.OrderResponseSchema, phase: 1 },
  { id: 'orderCancel', method: 'POST', path: '/orders/:id/cancel', auth: 'staff', permission: 'orders.cancel', who: 'Cashier+', summary: 'Cancel with reason. Cashier only until "new"; after that Manager/Owner. Audit logged.', body: S.ReasonBodySchema, response: S.OrderResponseSchema, phase: 1 },
  { id: 'sessionClose', method: 'POST', path: '/sessions/:id/close', auth: 'staff', permission: 'sessions.close', who: 'Cashier+', summary: 'Free the table (Phase 1: only when no order is still active; Phase 2 adds the paid-bill rule)', response: S.SessionCloseResponseSchema, phase: 1 },

  // ---- calls ----
  { id: 'callsList', method: 'GET', path: '/calls', auth: 'staff', permission: 'calls.handle', who: 'Staff', summary: 'Call alerts (open by default). Calls expire after 10 minutes.', query: S.CallsQuerySchema, response: S.CallsResponseSchema, phase: 1 },
  { id: 'callDone', method: 'POST', path: '/calls/:id/done', auth: 'staff', permission: 'calls.handle', who: 'Staff', summary: 'Mark a call done', response: S.CallResponseSchema, phase: 1 },

  // ---- out of stock ----
  { id: 'itemsList', method: 'GET', path: '/items', auth: 'staff', permission: 'items.availability', who: 'Kitchen, Cashier+', summary: 'All items of active categories incl. out-of-stock ones (kitchen stock panel). Addition to Section 7.', query: S.MenuQuerySchema, response: S.ItemsResponseSchema, phase: 1 },
  { id: 'itemAvailability', method: 'PATCH', path: '/items/:id/availability', auth: 'staff', permission: 'items.availability', who: 'Kitchen, Cashier+', summary: 'Out-of-stock toggle (menu.updated goes to every screen)', body: S.AvailabilityBodySchema, response: S.ItemResponseSchema, phase: 1 },

  // ---- devices ----
  { id: 'devicesList', method: 'GET', path: '/devices', auth: 'staff', permission: 'devices.block', who: 'Waiter+', summary: 'Known staff and customer devices', response: S.DevicesResponseSchema, phase: 1 },
  { id: 'deviceBlock', method: 'POST', path: '/devices/:id/block', auth: 'staff', permission: 'devices.block', who: 'Waiter+', summary: 'Block a customer device (no more orders or calls)', response: S.DeviceResponseSchema, phase: 1 },
  { id: 'deviceUnblock', method: 'POST', path: '/devices/:id/unblock', auth: 'staff', permission: 'devices.block', who: 'Waiter+', summary: 'Unblock a device', response: S.DeviceResponseSchema, phase: 1 },

  // ---- admin: menu ----
  { id: 'adminCategoriesList', method: 'GET', path: '/admin/categories', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'All categories (incl. inactive)', response: S.CategoriesResponseSchema, phase: 1 },
  { id: 'adminCategoryCreate', method: 'POST', path: '/admin/categories', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'Create category', body: S.CategoryCreateSchema, response: S.CategoryResponseSchema, status: 201, phase: 1 },
  { id: 'adminCategoryUpdate', method: 'PATCH', path: '/admin/categories/:id', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'Update category', body: S.CategoryUpdateSchema, response: S.CategoryResponseSchema, phase: 1 },
  { id: 'adminCategoryDelete', method: 'DELETE', path: '/admin/categories/:id', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'Delete an empty category', response: S.OkResponseSchema, phase: 1 },
  { id: 'adminItemsList', method: 'GET', path: '/admin/items', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'All items with variants and add-ons', response: S.ItemsResponseSchema, phase: 1 },
  { id: 'adminItemCreate', method: 'POST', path: '/admin/items', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'Create item', body: S.ItemCreateSchema, response: S.ItemResponseSchema, status: 201, phase: 1 },
  { id: 'adminItemGet', method: 'GET', path: '/admin/items/:id', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'One item', response: S.ItemResponseSchema, phase: 1 },
  { id: 'adminItemUpdate', method: 'PATCH', path: '/admin/items/:id', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'Update item (price changes are audit logged)', body: S.ItemUpdateSchema, response: S.ItemResponseSchema, phase: 1 },
  { id: 'adminItemDelete', method: 'DELETE', path: '/admin/items/:id', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'Delete item (old orders keep their snapshot)', response: S.OkResponseSchema, phase: 1 },
  { id: 'adminItemImage', method: 'POST', path: '/admin/items/:id/image', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'Photo upload: raw JPG/PNG/WebP body, max 1 MB; server re-encodes to max 800px, ~150 KB', bodyKind: 'image', response: S.ImageResponseSchema, phase: 1 },
  { id: 'adminItemImageDelete', method: 'DELETE', path: '/admin/items/:id/image', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'Remove photo', response: S.OkResponseSchema, phase: 1 },
  { id: 'adminVariantCreate', method: 'POST', path: '/admin/variants', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'Create variant (Small / Medium / Large)', body: S.VariantCreateSchema, response: S.VariantResponseSchema, status: 201, phase: 1 },
  { id: 'adminVariantUpdate', method: 'PATCH', path: '/admin/variants/:id', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'Update variant', body: S.VariantUpdateSchema, response: S.VariantResponseSchema, phase: 1 },
  { id: 'adminVariantDelete', method: 'DELETE', path: '/admin/variants/:id', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'Delete variant', response: S.OkResponseSchema, phase: 1 },
  { id: 'adminAddonCreate', method: 'POST', path: '/admin/addons', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'Create add-on (extra cheese)', body: S.AddonCreateSchema, response: S.AddonResponseSchema, status: 201, phase: 1 },
  { id: 'adminAddonUpdate', method: 'PATCH', path: '/admin/addons/:id', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'Update add-on', body: S.AddonUpdateSchema, response: S.AddonResponseSchema, phase: 1 },
  { id: 'adminAddonDelete', method: 'DELETE', path: '/admin/addons/:id', auth: 'staff', permission: 'menu.edit', who: 'Manager+', summary: 'Delete add-on', response: S.OkResponseSchema, phase: 1 },

  // ---- admin: tables & QR ----
  { id: 'adminTablesList', method: 'GET', path: '/admin/tables', auth: 'staff', permission: 'tables.manage', who: 'Owner, Manager', summary: 'Tables with qr_token and menu URL', response: S.AdminTablesResponseSchema, phase: 1 },
  { id: 'adminTableCreate', method: 'POST', path: '/admin/tables', auth: 'staff', permission: 'tables.manage', who: 'Owner, Manager', summary: 'Create table (qr_token = 16 random characters)', body: S.TableCreateSchema, response: S.AdminTableResponseSchema, status: 201, phase: 1 },
  { id: 'adminTableUpdate', method: 'PATCH', path: '/admin/tables/:id', auth: 'staff', permission: 'tables.manage', who: 'Owner, Manager', summary: 'Update table', body: S.TableUpdateSchema, response: S.AdminTableResponseSchema, phase: 1 },
  { id: 'adminTableDelete', method: 'DELETE', path: '/admin/tables/:id', auth: 'staff', permission: 'tables.manage', who: 'Owner, Manager', summary: 'Delete table (not while a session is open)', response: S.OkResponseSchema, phase: 1 },
  { id: 'adminTableRegenerateToken', method: 'POST', path: '/admin/tables/:id/regenerate-token', auth: 'staff', permission: 'tables.manage', who: 'Owner, Manager', summary: 'New qr_token (old printed QR stops working)', response: S.AdminTableResponseSchema, phase: 1 },
  { id: 'adminQrCards', method: 'GET', path: '/admin/qr-cards', auth: 'staff', permission: 'tables.manage', who: 'Owner, Manager', summary: 'Printable cards: WiFi QR + menu QR per table', response: S.QrCardsResponseSchema, phase: 1 },

  // ---- admin: staff & settings ----
  { id: 'adminUsersList', method: 'GET', path: '/admin/users', auth: 'staff', permission: 'staff.manage', who: 'Owner', summary: 'Staff users', response: S.UsersResponseSchema, phase: 1 },
  { id: 'adminUserCreate', method: 'POST', path: '/admin/users', auth: 'staff', permission: 'staff.manage', who: 'Owner', summary: 'Create staff user with PIN (stored as scrypt hash)', body: S.UserCreateSchema, response: S.UserResponseSchema, status: 201, phase: 1 },
  { id: 'adminUserUpdate', method: 'PATCH', path: '/admin/users/:id', auth: 'staff', permission: 'staff.manage', who: 'Owner', summary: 'Update name / role / PIN / active (PIN change logs the user out)', body: S.UserUpdateSchema, response: S.UserResponseSchema, phase: 1 },
  { id: 'adminUserDelete', method: 'DELETE', path: '/admin/users/:id', auth: 'staff', permission: 'staff.manage', who: 'Owner', summary: 'Remove staff user (the last owner cannot be removed)', response: S.OkResponseSchema, phase: 1 },
  { id: 'adminSettingsGet', method: 'GET', path: '/admin/settings', auth: 'staff', permission: 'settings.manage', who: 'Owner', summary: 'Settings', response: S.SettingsResponseSchema, phase: 1 },
  { id: 'adminSettingsUpdate', method: 'PUT', path: '/admin/settings', auth: 'staff', permission: 'settings.manage', who: 'Owner', summary: 'Update settings (partial)', body: S.SettingsUpdateSchema, response: S.SettingsResponseSchema, phase: 1 },
  { id: 'adminLogo', method: 'POST', path: '/admin/settings/logo', auth: 'staff', permission: 'settings.manage', who: 'Owner', summary: 'Restaurant logo upload (raw image body, max 1 MB)', bodyKind: 'image', response: S.ImageResponseSchema, phase: 1 },
  { id: 'systemInfo', method: 'GET', path: '/system/info', auth: 'staff', permission: 'system.info', who: 'Owner', summary: 'IP addresses, version, license, connected devices', response: S.SystemInfoResponseSchema, phase: 1 },

  // ---- test only ----
  { id: 'testReset', method: 'POST', path: '/__test__/reset', auth: 'none', who: 'Test runner', summary: 'Wipe database and load a fixed fixture', body: S.TestResetBodySchema, response: TestResetResponseSchema, phase: 1, testOnly: true },
  { id: 'testClock', method: 'POST', path: '/__test__/clock', auth: 'none', who: 'Test runner', summary: 'Move the server clock forward', body: S.TestClockBodySchema, response: z.object({ server_time: S.EpochMs }), phase: 1, testOnly: true },
] as const satisfies readonly Endpoint[];

export type EndpointId = (typeof ENDPOINTS)[number]['id'];

export function endpointById(id: EndpointId): Endpoint {
  const e = ENDPOINTS.find((x) => x.id === id);
  if (!e) throw new Error(`unknown endpoint ${id}`);
  return e as Endpoint;
}

/** Fill :params in an endpoint path. */
export function buildPath(path: string, params: Record<string, string> = {}): string {
  return path.replace(/:([a-zA-Z_]+)/g, (_, k: string) => {
    const v = params[k];
    if (v === undefined) throw new Error(`missing path param ${k}`);
    return encodeURIComponent(v);
  });
}

/** Header the customer phone sends so the server can rate-limit and block devices. */
export const DEVICE_ID_HEADER = 'x-device-id';

/** Business limits from the spec (Section 11) */
export const LIMITS = {
  staffTokenTtlMs: 12 * 60 * 60 * 1000,
  customerJoinTtlMs: 6 * 60 * 60 * 1000,
  customerSessionTtlMs: 24 * 60 * 60 * 1000,
  pinMaxAttempts: 5,
  pinLockMs: 5 * 60 * 1000,
  orderIntervalMs: 20 * 1000,
  maxItemsPerOrder: MAX_ITEMS_PER_ORDER,
  callsPerHourPerDevice: 10,
  callExpireMs: 10 * 60 * 1000,
  imageMaxBytes: 1024 * 1024,
  imageMaxPx: 800,
  imageTargetBytes: 150 * 1024,
  qrTokenLength: 16,
} as const;
