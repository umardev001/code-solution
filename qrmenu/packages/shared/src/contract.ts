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
  /** request body is a raw image (image/jpeg, image/png, image/webp), max 1 MB; file = raw bytes (application/octet-stream), e.g. a backup */
  bodyKind?: 'json' | 'image' | 'file';
  response: z.ZodType;
  /** png = binary image instead of JSON (slip preview); file = download (Content-Disposition: attachment) */
  responseKind?: 'json' | 'png' | 'file';
  /** also answers text/csv with ?format=csv */
  csv?: boolean;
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
  { id: 'publicBill', method: 'GET', path: '/public/bill', auth: 'customer', who: 'Customer', summary: 'Running bill of this table: lines, subtotal, service charge, tax, total (the printed bill once it is made)', response: S.PublicBillResponseSchema, phase: 5 },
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
  { id: 'orderItemReady', method: 'PATCH', path: '/orders/:id/items/:item_id', auth: 'staff', permission: 'orders.kitchen_status', who: 'Kitchen, Manager+', summary: 'Tick one item ready (item-level KDS). The order becomes "preparing" with the first tick and "ready" when every item is ready.', body: S.OrderItemReadyBodySchema, response: S.OrderResponseSchema, phase: 5 },
  { id: 'orderItemCancel', method: 'POST', path: '/orders/:id/items/:item_id/cancel', auth: 'staff', permission: 'orders.cancel', who: 'Cashier+', summary: 'Cancel one item with reason (same rules as an order cancel). Prints a CANCEL KOT if the KOT was sent. Audit logged.', body: S.ReasonBodySchema, response: S.OrderResponseSchema, phase: 5 },
  { id: 'stationsList', method: 'GET', path: '/stations', auth: 'staff', permission: 'orders.view', who: 'Staff', summary: 'Kitchen stations (from the categories), for the kitchen screen filter', response: S.StationsResponseSchema, phase: 5 },
  { id: 'tableTransfer', method: 'POST', path: '/tables/:id/transfer', auth: 'staff', permission: 'tables.transfer', who: 'Waiter+', summary: 'Move the open session (orders, bill, calls) to a free table. Customer phones follow it.', body: S.TableTransferBodySchema, response: S.TableMoveResponseSchema, phase: 5 },
  { id: 'tableMerge', method: 'POST', path: '/tables/:id/merge', auth: 'staff', permission: 'tables.transfer', who: 'Waiter+', summary: 'Merge this table into another occupied table: one session, one bill. Not allowed once a bill is made (BILL_EXISTS).', body: S.TableMergeBodySchema, response: S.TableMoveResponseSchema, phase: 5 },
  { id: 'sessionsList', method: 'GET', path: '/sessions', auth: 'staff', permission: 'bill.manage', who: 'Cashier+', summary: 'Takeaway / delivery tickets (?kind=counter|takeaway|delivery|dine_in|all, ?status=open|today) with order count, amount and bill', query: S.SessionsQuerySchema, response: S.SessionsResponseSchema, phase: 5 },
  { id: 'sessionClose', method: 'POST', path: '/sessions/:id/close', auth: 'staff', permission: 'sessions.close', who: 'Cashier+', summary: 'Free the table: only when no order is still active and the bill is paid. (A payment closes the session by itself when all food is served.)', response: S.SessionCloseResponseSchema, phase: 1 },

  // ---- bills and payments (Phase 2) ----
  { id: 'billPreview', method: 'GET', path: '/sessions/:id/bill', auth: 'staff', permission: 'bill.manage', who: 'Cashier+', summary: 'Bill preview: merged lines of all orders, subtotal, discount (?discount_type=&discount_value=), service charge, tax, rounding, total', query: S.BillPreviewQuerySchema, response: S.BillPreviewResponseSchema, phase: 2 },
  { id: 'billCreate', method: 'POST', path: '/sessions/:id/bill', auth: 'staff', permission: 'bill.manage', who: 'Cashier+', summary: 'Make the bill (or revise the unpaid bill) with discount; table becomes "bill printed". Discount above the role limit needs approval {user_id, pin} of an Owner (or Manager within the manager limit). Audit logged.', body: S.BillCreateBodySchema, response: S.BillResponseSchema, phase: 2 },
  { id: 'billsList', method: 'GET', path: '/bills', auth: 'staff', permission: 'bill.manage', who: 'Cashier+', summary: 'Bills of the current business day (?day=all|<id>, ?status=)', query: S.BillsQuerySchema, response: S.BillsResponseSchema, phase: 2 },
  { id: 'billGet', method: 'GET', path: '/bills/:id', auth: 'staff', permission: 'bill.manage', who: 'Cashier+', summary: 'One bill with payments', response: S.BillResponseSchema, phase: 2 },
  { id: 'paymentCreate', method: 'POST', path: '/bills/:id/payments', auth: 'staff', permission: 'bill.manage', who: 'Cashier+', summary: '{method, amount, reference, tendered}. Split payment = several calls. When the bill is fully paid and no order is still in the kitchen, the session closes and the table is free.', body: S.PaymentBodySchema, response: S.PaymentResponseSchema, status: 201, phase: 2 },
  { id: 'billPrint', method: 'POST', path: '/bills/:id/print', auth: 'staff', permission: 'bill.manage', who: 'Cashier+', summary: 'Print / reprint the bill (reprints say COPY and are audit logged)', body: S.BillPrintBodySchema, response: S.BillResponseSchema, phase: 2 },
  { id: 'billVoid', method: 'POST', path: '/bills/:id/void', auth: 'staff', permission: 'orders.cancel_any', who: 'Manager+', summary: 'Void an unpaid bill with a reason (number is kept, table can order again). Audit logged.', body: S.BillVoidBodySchema, response: S.BillResponseSchema, phase: 2 },

  // ---- business day (Phase 2) ----
  { id: 'dayCurrent', method: 'GET', path: '/days/current', auth: 'staff', permission: 'bill.manage', who: 'Cashier+', summary: 'Open business day with live totals (null if none)', response: S.DayCurrentResponseSchema, phase: 2 },
  { id: 'daysList', method: 'GET', path: '/days', auth: 'staff', permission: 'reports.all_days', who: 'Manager+', summary: 'Past business days with their Z-report totals', query: S.DaysQuerySchema, response: S.DaysResponseSchema, phase: 2 },
  { id: 'dayOpen', method: 'POST', path: '/days/open', auth: 'staff', permission: 'bill.manage', who: 'Cashier+', summary: 'Day open with opening cash. (An order without an open day opens one by itself; this then only sets the opening cash.)', body: S.DayOpenBodySchema, response: S.DayResponseSchema, status: 201, phase: 2 },
  { id: 'dayClose', method: 'POST', path: '/days/close', auth: 'staff', permission: 'bill.manage', who: 'Cashier+', summary: 'Day close (Z-report): blocked while tables have unpaid orders; freezes totals and prints the day report', body: S.DayCloseBodySchema, response: S.DayCloseResponseSchema, phase: 2 },

  // ---- reports (Phase 2: basic) ----
  { id: 'reportSummary', method: 'GET', path: '/reports/summary', auth: 'staff', permission: 'reports.view', who: 'Manager+ (Cashier: today only)', summary: 'Sales summary ?day=|?from=&to=&format=csv', query: S.ReportQuerySchema, response: S.SummaryReportSchema, csv: true, phase: 2 },
  { id: 'reportItems', method: 'GET', path: '/reports/items', auth: 'staff', permission: 'reports.view', who: 'Manager+ (Cashier: today only)', summary: 'Item and category sales ?day=|?from=&to=&format=csv', query: S.ReportQuerySchema, response: S.ItemsReportSchema, csv: true, phase: 2 },
  { id: 'reportHourly', method: 'GET', path: '/reports/hourly', auth: 'staff', permission: 'reports.view', who: 'Manager+ (Cashier: today only)', summary: 'Orders, items and paid bills per hour (server time zone) ?day=|?from=&to=&format=csv', query: S.ReportQuerySchema, response: S.HourlyReportSchema, csv: true, phase: 5 },
  { id: 'reportStaff', method: 'GET', path: '/reports/staff', auth: 'staff', permission: 'reports.view', who: 'Manager+ (Cashier: today only)', summary: 'Per staff member: orders taken, approved, served, bills, payments, discounts, cancellations ?day=|?from=&to=&format=csv', query: S.ReportQuerySchema, response: S.StaffReportSchema, csv: true, phase: 5 },
  { id: 'reportCancellations', method: 'GET', path: '/reports/cancellations', auth: 'staff', permission: 'reports.view', who: 'Manager+ (Cashier: today only)', summary: 'Cancelled orders and items, rejected orders, void bills and discounts, with reason and who ?day=|?from=&to=&format=csv', query: S.ReportQuerySchema, response: S.CancellationsReportSchema, csv: true, phase: 5 },

  // ---- print queue (Phase 2) ----
  { id: 'printJobsList', method: 'GET', path: '/print-jobs', auth: 'staff', permission: 'bill.manage', who: 'Cashier+', summary: 'Print queue (newest first) and printer status', query: S.PrintJobsQuerySchema, response: S.PrintJobsResponseSchema, phase: 2 },
  { id: 'printJobReprint', method: 'POST', path: '/print-jobs/:id/reprint', auth: 'staff', permission: 'bill.manage', who: 'Cashier+', summary: 'Print the same slip again (new job). Audit logged.', response: S.PrintJobResponseSchema, status: 201, phase: 2 },
  { id: 'printJobCancel', method: 'POST', path: '/print-jobs/:id/cancel', auth: 'staff', permission: 'bill.manage', who: 'Cashier+', summary: 'Remove a waiting job from the queue', response: S.PrintJobResponseSchema, phase: 2 },
  { id: 'printJobPreview', method: 'GET', path: '/print-jobs/:id/preview', auth: 'staff', permission: 'bill.manage', who: 'Cashier+', summary: 'The slip exactly as it is sent to the printer, as a black/white PNG', response: z.unknown(), responseKind: 'png', phase: 2 },
  { id: 'printerRetry', method: 'POST', path: '/printers/:id/retry', auth: 'staff', permission: 'bill.manage', who: 'Cashier+', summary: 'Try the waiting jobs of this printer now', response: S.PrinterRetryResponseSchema, phase: 2 },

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

  // ---- first-start setup wizard (Phase 3) ----
  { id: 'setupStatus', method: 'GET', path: '/setup', auth: 'none', who: 'Anyone', summary: 'Is the first-start setup wizard still needed, and may this device run it (only the server device itself)?', response: S.SetupStatusResponseSchema, phase: 3 },
  { id: 'setupComplete', method: 'POST', path: '/setup', auth: 'none', who: 'Owner, on the server device, first start only', summary: 'Finish the wizard: restaurant, tables 1..N, Owner name + new PIN, WiFi, printers. Logs the Owner in. SETUP_DONE once finished; FORBIDDEN from another device.', body: S.SetupBodySchema, response: S.SetupResponseSchema, status: 201, phase: 3 },

  // ---- admin: staff & settings ----
  { id: 'adminUsersList', method: 'GET', path: '/admin/users', auth: 'staff', permission: 'staff.manage', who: 'Owner', summary: 'Staff users', response: S.UsersResponseSchema, phase: 1 },
  { id: 'adminUserCreate', method: 'POST', path: '/admin/users', auth: 'staff', permission: 'staff.manage', who: 'Owner', summary: 'Create staff user with PIN (stored as scrypt hash)', body: S.UserCreateSchema, response: S.UserResponseSchema, status: 201, phase: 1 },
  { id: 'adminUserUpdate', method: 'PATCH', path: '/admin/users/:id', auth: 'staff', permission: 'staff.manage', who: 'Owner', summary: 'Update name / role / PIN / active (PIN change logs the user out)', body: S.UserUpdateSchema, response: S.UserResponseSchema, phase: 1 },
  { id: 'adminUserDelete', method: 'DELETE', path: '/admin/users/:id', auth: 'staff', permission: 'staff.manage', who: 'Owner', summary: 'Remove staff user (the last owner cannot be removed)', response: S.OkResponseSchema, phase: 1 },
  { id: 'adminSettingsGet', method: 'GET', path: '/admin/settings', auth: 'staff', permission: 'settings.manage', who: 'Owner', summary: 'Settings', response: S.SettingsResponseSchema, phase: 1 },
  { id: 'adminSettingsUpdate', method: 'PUT', path: '/admin/settings', auth: 'staff', permission: 'settings.manage', who: 'Owner', summary: 'Update settings (partial)', body: S.SettingsUpdateSchema, response: S.SettingsResponseSchema, phase: 1 },
  { id: 'adminLogo', method: 'POST', path: '/admin/settings/logo', auth: 'staff', permission: 'settings.manage', who: 'Owner', summary: 'Restaurant logo upload (raw image body, max 1 MB)', bodyKind: 'image', response: S.ImageResponseSchema, phase: 1 },
  { id: 'adminPrintersList', method: 'GET', path: '/admin/printers', auth: 'staff', permission: 'settings.manage', who: 'Owner', summary: 'Printers with status', response: S.PrintersResponseSchema, phase: 2 },
  { id: 'adminPrinterCreate', method: 'POST', path: '/admin/printers', auth: 'staff', permission: 'settings.manage', who: 'Owner', summary: 'Add printer (LAN 9100 / USB Windows printer / Bluetooth on Android host)', body: S.PrinterCreateSchema, response: S.PrinterResponseSchema, status: 201, phase: 2 },
  { id: 'adminPrinterUpdate', method: 'PATCH', path: '/admin/printers/:id', auth: 'staff', permission: 'settings.manage', who: 'Owner', summary: 'Update printer', body: S.PrinterUpdateSchema, response: S.PrinterResponseSchema, phase: 2 },
  { id: 'adminPrinterDelete', method: 'DELETE', path: '/admin/printers/:id', auth: 'staff', permission: 'settings.manage', who: 'Owner', summary: 'Delete printer (its categories go back to the kitchen printer, waiting jobs fail)', response: S.OkResponseSchema, phase: 2 },
  { id: 'adminPrinterTest', method: 'POST', path: '/admin/printers/:id/test', auth: 'staff', permission: 'settings.manage', who: 'Owner', summary: 'Test print with an Urdu and an English line; waits for the first try (max ~6 s)', response: S.PrintJobResponseSchema, phase: 2 },
  // ---- backup and restore (Phase 3) ----
  { id: 'adminBackupDownload', method: 'GET', path: '/admin/backup', auth: 'staff', permission: 'backup.manage', who: 'Owner', summary: 'Make a backup now and download it (.qrbackup = zip: manifest.json + qrmenu.db + uploads/). A copy stays in the backups folder.', response: z.unknown(), responseKind: 'file', phase: 3 },
  { id: 'adminRestore', method: 'POST', path: '/admin/restore', auth: 'staff', permission: 'backup.manage', who: 'Owner', summary: 'Restore from an uploaded backup file (raw body, max 512 MB). The current data is backed up first; screens reconnect and staff may need to log in again.', bodyKind: 'file', response: S.RestoreResponseSchema, phase: 3 },
  { id: 'adminBackupsList', method: 'GET', path: '/admin/backups', auth: 'staff', permission: 'backup.manage', who: 'Owner', summary: 'Saved backups on the server device (automatic every 2 hours and at day close, last 30 kept)', response: S.BackupsResponseSchema, phase: 3 },
  { id: 'adminBackupCreate', method: 'POST', path: '/admin/backups', auth: 'staff', permission: 'backup.manage', who: 'Owner', summary: 'Make a backup now (kept in the backups folder and the extra folder)', response: S.BackupResponseSchema, status: 201, phase: 3 },
  { id: 'adminBackupFolder', method: 'PUT', path: '/admin/backups/folder', auth: 'staff', permission: 'backup.manage', who: 'Owner', summary: "Second folder that gets a copy of every backup (USB drive, Google Drive desktop folder); '' = none. Version B only.", body: S.BackupFolderBodySchema, response: S.BackupsResponseSchema, phase: 3 },
  { id: 'adminBackupGet', method: 'GET', path: '/admin/backups/:name', auth: 'staff', permission: 'backup.manage', who: 'Owner', summary: 'Download a saved backup', response: z.unknown(), responseKind: 'file', phase: 3 },
  { id: 'adminBackupRestore', method: 'POST', path: '/admin/backups/:name/restore', auth: 'staff', permission: 'backup.manage', who: 'Owner', summary: 'Restore a saved backup (the current data is backed up first)', response: S.RestoreResponseSchema, phase: 3 },
  { id: 'systemInfo', method: 'GET', path: '/system/info', auth: 'staff', permission: 'system.info', who: 'Owner', summary: 'IP addresses, version, license, connected devices', response: S.SystemInfoResponseSchema, phase: 1 },
  { id: 'adminAudit', method: 'GET', path: '/admin/audit', auth: 'staff', permission: 'audit.view', who: 'Manager+', summary: 'Audit log: who cancelled, discounted, voided, deleted or changed a price (?from=&to=&user_id=&action=&before=&limit=), newest first', query: S.AuditQuerySchema, response: S.AuditResponseSchema, phase: 5 },
  { id: 'licenseStatus', method: 'GET', path: '/license', auth: 'staff', permission: 'orders.view', who: 'Staff', summary: 'Trial / license state for the staff banner (days left, expired)', response: S.LicenseStatusSchema, phase: 5 },
  { id: 'adminLicense', method: 'GET', path: '/admin/license', auth: 'staff', permission: 'backup.manage', who: 'Owner', summary: 'License details and the device code to send for a license', response: S.AdminLicenseResponseSchema, phase: 5 },
  { id: 'adminLicenseActivate', method: 'POST', path: '/admin/license', auth: 'staff', permission: 'backup.manage', who: 'Owner', summary: 'Activate a license key offline (Ed25519 signature checked with the public key inside the app)', body: S.LicenseActivateBodySchema, response: S.AdminLicenseResponseSchema, phase: 5 },

  // ---- Phase 6: pilot support ----
  { id: 'supportInfo', method: 'GET', path: '/admin/support', auth: 'staff', permission: 'system.info', who: 'Owner', summary: 'Support page: version, license, device code, server IP, last errors, staff feedback, update state', response: S.SupportInfoSchema, phase: 6 },
  { id: 'supportLogs', method: 'GET', path: '/admin/support/logs', auth: 'staff', permission: 'system.info', who: 'Owner', summary: '"Export logs": a zip (support.json, errors, feedback, settings without passwords, printers, recent print jobs) to send on WhatsApp. No PINs, tokens or keys.', response: z.unknown(), responseKind: 'file', phase: 6 },
  { id: 'feedbackCreate', method: 'POST', path: '/feedback', auth: 'staff', permission: 'orders.view', who: 'Staff', summary: 'Report a problem / idea from any staff screen (pilot feedback), saved on the server', body: S.FeedbackBodySchema, response: S.FeedbackResponseSchema, status: 201, phase: 6 },
  { id: 'updateCheck', method: 'GET', path: '/admin/update', auth: 'staff', permission: 'system.info', who: 'Owner', summary: 'Is a newer version out? Reads the update feed when there is internet (cached; ?force=1 asks again). Never installs anything.', query: S.UpdateQuerySchema, response: S.UpdateInfoSchema, phase: 6 },

  // ---- test only ----
  { id: 'testReset', method: 'POST', path: '/__test__/reset', auth: 'none', who: 'Test runner', summary: 'Wipe database and load a fixed fixture', body: S.TestResetBodySchema, response: TestResetResponseSchema, phase: 1, testOnly: true },
  { id: 'testHostStatus', method: 'POST', path: '/__test__/host-status', auth: 'none', who: 'Test runner', summary: 'Pretend to be the Android host reporting battery / IP (host.status)', body: S.TestHostStatusBodySchema, response: S.HostStatusSchema, phase: 4, testOnly: true },
  { id: 'testLicenseKey', method: 'POST', path: '/__test__/license-key', auth: 'none', who: 'Test runner', summary: 'Also trust this license public key (tests sign their own licenses; no private key in the repo)', body: S.TestLicenseKeyBodySchema, response: S.OkResponseSchema, phase: 5, testOnly: true },
  { id: 'testError', method: 'POST', path: '/__test__/error', auth: 'none', who: 'Test runner', summary: 'Throw a plain error inside a handler (500 INTERNAL), or with crash:false only log a warning, so the error log can be checked', body: S.TestErrorBodySchema, response: S.OkResponseSchema, phase: 6, testOnly: true },
  { id: 'testUpdateFeed', method: 'POST', path: '/__test__/update-feed', auth: 'none', who: 'Test runner', summary: 'Answer the update check with this feed instead of the internet (the cached answer stays until ?force=1 or it expires)', body: S.TestUpdateFeedBodySchema, response: S.OkResponseSchema, phase: 6, testOnly: true },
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
