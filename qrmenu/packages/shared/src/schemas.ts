/**
 * Zod schemas for every JSON shape in the API (spec Sections 6 and 7).
 * Request schemas validate input on the server ("Input har endpoint par schema se check ho").
 * Response schemas are used by tests/api-contract so any server (Node or Android) is checked
 * against the same contract. TypeScript types are inferred from these schemas.
 *
 * Conventions: snake_case fields, ids are ULID strings, times are epoch milliseconds,
 * money is integer paisa, rates are integer basis points (1600 = 16%).
 */
import { z } from 'zod';
import { ROLES, PERMISSIONS } from './permissions.js';
import { ITEM_TAGS, MAX_ITEMS_PER_ORDER } from './menu-helpers.js';

// ---------- primitives ----------
export const Id = z.string().min(1).max(64);
export const Paisa = z.number().int().min(0).max(100_000_000_00); // up to Rs 100 crore
export const SignedPaisa = z.number().int();
export const EpochMs = z.number().int().min(0);
export const BasisPoints = z.number().int().min(0).max(10000);
export const RoleSchema = z.enum(ROLES);
export const PermissionSchema = z.enum(PERMISSIONS);
export const LangSchema = z.enum(['en', 'ur']);
export const OrderStatusSchema = z.enum(['pending_approval', 'new', 'preparing', 'ready', 'served', 'rejected', 'cancelled']);
export const OrderSourceSchema = z.enum(['qr', 'waiter', 'counter']);
export const OrderTypeSchema = z.enum(['dine_in', 'takeaway', 'delivery']);
export const TableStatusSchema = z.enum(['free', 'occupied', 'bill_printed']);
export const SessionStatusSchema = z.enum(['open', 'bill_printed', 'closed']);
export const CallTypeSchema = z.enum(['waiter', 'water', 'bill']);
export const CallStatusSchema = z.enum(['open', 'done', 'expired']);
export const OrderApprovalSchema = z.enum(['off', 'first', 'all']);
export const RoundingSchema = z.union([z.literal(0), z.literal(100), z.literal(500), z.literal(1000)]);
export const WifiTypeSchema = z.enum(['WPA', 'WEP', 'nopass']);
export const ItemTagSchema = z.enum(ITEM_TAGS);
export const PinSchema = z.string().regex(/^\d{4,6}$/, 'PIN must be 4-6 digits');

const name = z.string().trim().min(1).max(80);
const nameOptional = z.string().trim().max(80);
const text = (max: number) => z.string().trim().max(max);

// ---------- error ----------
export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'TOKEN_EXPIRED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'INVALID_PIN',
  'USER_LOCKED',
  'INVALID_QR',
  'SESSION_CLOSED',
  'ITEM_UNAVAILABLE',
  'TOO_MANY_ITEMS',
  'RATE_LIMITED',
  'INVALID_STATUS_TRANSITION',
  'ACTIVE_ORDERS',
  'DEVICE_BLOCKED',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'INTERNAL',
] as const;
export const ErrorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ErrorResponseSchema = z.object({
  error: z.object({
    code: ErrorCodeSchema,
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

/** HTTP status used for each error code (same on every server). */
export const ERROR_HTTP_STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  TOKEN_EXPIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INVALID_PIN: 401,
  USER_LOCKED: 423,
  INVALID_QR: 403,
  SESSION_CLOSED: 410,
  ITEM_UNAVAILABLE: 409,
  TOO_MANY_ITEMS: 400,
  RATE_LIMITED: 429,
  INVALID_STATUS_TRANSITION: 409,
  ACTIVE_ORDERS: 409,
  DEVICE_BLOCKED: 403,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  INTERNAL: 500,
};

// ---------- entities ----------
export const SettingsSchema = z.object({
  restaurant_name: z.string(),
  restaurant_name_ur: z.string(),
  logo_url: z.string().nullable(),
  address: z.string(),
  phone: z.string(),
  ntn: z.string(),
  currency: z.string(),
  tax_rate_bp: BasisPoints,
  tax_inclusive: z.boolean(),
  tax_on_service_charge: z.boolean(),
  service_charge_bp: BasisPoints,
  rounding: RoundingSchema,
  order_approval: OrderApprovalSchema,
  languages: z.array(LangSchema).min(1),
  default_lang: LangSchema,
  show_unavailable_items: z.boolean(),
  wifi_ssid: z.string(),
  wifi_password: z.string(),
  wifi_type: WifiTypeSchema,
  discount_limits: z.object({ cashier_bp: BasisPoints, manager_bp: BasisPoints }),
  server_url: z.string(),
  bill_footer: z.string(),
  updated_at: EpochMs,
});
export type Settings = z.infer<typeof SettingsSchema>;

export const SettingsUpdateSchema = z
  .object({
    restaurant_name: name,
    restaurant_name_ur: nameOptional,
    address: text(200),
    phone: text(40),
    ntn: text(40),
    currency: z.string().trim().min(1).max(8),
    tax_rate_bp: BasisPoints,
    tax_inclusive: z.boolean(),
    tax_on_service_charge: z.boolean(),
    service_charge_bp: BasisPoints,
    rounding: RoundingSchema,
    order_approval: OrderApprovalSchema,
    languages: z.array(LangSchema).min(1),
    default_lang: LangSchema,
    show_unavailable_items: z.boolean(),
    wifi_ssid: text(64),
    wifi_password: text(64),
    wifi_type: WifiTypeSchema,
    discount_limits: z.object({ cashier_bp: BasisPoints, manager_bp: BasisPoints }),
    server_url: z.union([z.literal(''), z.string().trim().regex(/^https?:\/\/[^\s/]+(:\d+)?\/?$/, 'like http://192.168.1.10')]),
    bill_footer: text(200),
  })
  .partial()
  .strict();
export type SettingsUpdate = z.infer<typeof SettingsUpdateSchema>;

export const CategorySchema = z.object({
  id: Id,
  name_en: z.string(),
  name_ur: z.string(),
  name: z.string(),
  sort: z.number().int(),
  active: z.boolean(),
  printer_id: Id.nullable(),
});
export type Category = z.infer<typeof CategorySchema>;

export const VariantSchema = z.object({
  id: Id,
  item_id: Id,
  name_en: z.string(),
  name_ur: z.string(),
  name: z.string(),
  price: Paisa,
  sort: z.number().int(),
});
export type Variant = z.infer<typeof VariantSchema>;

export const AddonSchema = z.object({
  id: Id,
  item_id: Id,
  name_en: z.string(),
  name_ur: z.string(),
  name: z.string(),
  price: Paisa,
  max_qty: z.number().int().min(1),
  available: z.boolean(),
});
export type Addon = z.infer<typeof AddonSchema>;

export const ItemSchema = z.object({
  id: Id,
  category_id: Id,
  name_en: z.string(),
  name_ur: z.string(),
  name: z.string(),
  desc_en: z.string(),
  desc_ur: z.string(),
  desc: z.string(),
  base_price: Paisa,
  image_url: z.string().nullable(),
  tags: z.array(z.string()),
  available: z.boolean(),
  sort: z.number().int(),
  variants: z.array(VariantSchema),
  addons: z.array(AddonSchema),
  updated_at: EpochMs,
});
export type Item = z.infer<typeof ItemSchema>;

export const RestaurantInfoSchema = z.object({
  name: z.string(),
  name_ur: z.string(),
  logo_url: z.string().nullable(),
  address: z.string(),
  phone: z.string(),
  currency: z.string(),
  languages: z.array(LangSchema),
  default_lang: LangSchema,
  tax_inclusive: z.boolean(),
  tax_rate_bp: BasisPoints,
  service_charge_bp: BasisPoints,
});
export type RestaurantInfo = z.infer<typeof RestaurantInfoSchema>;

export const PublicMenuSchema = z.object({
  restaurant: RestaurantInfoSchema,
  lang: LangSchema,
  categories: z.array(CategorySchema),
  items: z.array(ItemSchema),
  version: z.string(),
  server_time: EpochMs,
});
export type PublicMenu = z.infer<typeof PublicMenuSchema>;

export const SessionSchema = z.object({
  id: Id,
  table_id: Id,
  opened_at: EpochMs,
  closed_at: EpochMs.nullable(),
  status: SessionStatusSchema,
  session_code: z.string(),
  guests: z.number().int().nullable(),
  waiter_id: Id.nullable(),
});
export type Session = z.infer<typeof SessionSchema>;

export const TableSchema = z.object({
  id: Id,
  label: z.string(),
  area: z.string(),
  seats: z.number().int(),
  sort: z.number().int(),
  status: TableStatusSchema,
  /** table needs attention: an open call (waiter / water / bill) or an order waiting for approval */
  attention: z.boolean(),
  current_session_id: Id.nullable(),
  session: SessionSchema.nullable(),
  open_calls: z.number().int(),
  pending_approval: z.number().int(),
  active_orders: z.number().int(),
});
export type Table = z.infer<typeof TableSchema>;

export const AdminTableSchema = TableSchema.extend({
  qr_token: z.string(),
  menu_url: z.string(),
});
export type AdminTable = z.infer<typeof AdminTableSchema>;

export const OrderItemVariantSchema = z.object({ id: Id, name_en: z.string(), name_ur: z.string(), price: Paisa });
export const OrderItemAddonSchema = z.object({ id: Id, name_en: z.string(), name_ur: z.string(), price: Paisa, qty: z.number().int().min(1) });

export const OrderItemSchema = z.object({
  id: Id,
  item_id: Id,
  name_en: z.string(),
  name_ur: z.string(),
  variant: OrderItemVariantSchema.nullable(),
  addons: z.array(OrderItemAddonSchema),
  unit_price: Paisa,
  qty: z.number().int().min(1),
  note: z.string(),
  line_total: Paisa,
  cancelled: z.boolean(),
  cancel_reason: z.string().nullable(),
});
export type OrderItem = z.infer<typeof OrderItemSchema>;

export const OrderSchema = z.object({
  id: Id,
  session_id: Id.nullable(),
  table_id: Id.nullable(),
  table_label: z.string().nullable(),
  business_day_id: Id,
  day_no: z.number().int().min(1),
  source: OrderSourceSchema,
  type: OrderTypeSchema,
  status: OrderStatusSchema,
  /** true when this is not the first order of the session (KOT prints "ADD-ON") */
  is_addon: z.boolean(),
  note: z.string(),
  created_by: Id.nullable(),
  created_by_name: z.string().nullable(),
  device_id: z.string().nullable(),
  created_at: EpochMs,
  accepted_at: EpochMs.nullable(),
  ready_at: EpochMs.nullable(),
  served_at: EpochMs.nullable(),
  updated_at: EpochMs,
  cancel_reason: z.string().nullable(),
  cancelled_by: Id.nullable(),
  items: z.array(OrderItemSchema),
  total: Paisa,
});
export type Order = z.infer<typeof OrderSchema>;

/** What a customer sees about their own orders (no staff / device data). */
export const PublicOrderSchema = OrderSchema.pick({
  id: true,
  day_no: true,
  status: true,
  is_addon: true,
  note: true,
  created_at: true,
  accepted_at: true,
  ready_at: true,
  served_at: true,
  updated_at: true,
  cancel_reason: true,
  items: true,
  total: true,
});
export type PublicOrder = z.infer<typeof PublicOrderSchema>;

export const CallSchema = z.object({
  id: Id,
  table_id: Id,
  table_label: z.string(),
  session_id: Id.nullable(),
  type: CallTypeSchema,
  status: CallStatusSchema,
  created_at: EpochMs,
  done_at: EpochMs.nullable(),
  done_by: Id.nullable(),
});
export type Call = z.infer<typeof CallSchema>;

export const StaffSummarySchema = z.object({ id: Id, name: z.string(), role: RoleSchema });
export type StaffSummary = z.infer<typeof StaffSummarySchema>;

export const UserSchema = z.object({
  id: Id,
  name: z.string(),
  role: RoleSchema,
  active: z.boolean(),
  created_at: EpochMs,
  locked_until: EpochMs.nullable(),
});
export type User = z.infer<typeof UserSchema>;

export const DeviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['staff', 'customer']),
  last_seen: EpochMs,
  ip: z.string(),
  blocked: z.boolean(),
  online: z.boolean(),
});
export type Device = z.infer<typeof DeviceSchema>;

// ---------- requests ----------
export const MenuQuerySchema = z.object({ lang: LangSchema.optional() });

export const SessionJoinBodySchema = z.object({
  /** table label as printed in the QR link (/t/5) or table id */
  table: z.string().trim().min(1).max(64),
  qr_token: z.string().trim().min(1).max(64),
});
export type SessionJoinBody = z.infer<typeof SessionJoinBodySchema>;

export const SessionJoinResponseSchema = z.object({
  session_token: z.string(),
  expires_at: EpochMs,
  table: z.object({ id: Id, label: z.string() }),
  session_id: Id.nullable(),
});
export type SessionJoinResponse = z.infer<typeof SessionJoinResponseSchema>;


export const OrderLineInputSchema = z.object({
  item_id: Id,
  variant_id: Id.nullable().optional(),
  addons: z.array(z.object({ addon_id: Id, qty: z.number().int().min(1).max(20) })).max(20).optional(),
  qty: z.number().int().min(1).max(MAX_ITEMS_PER_ORDER),
  note: text(200).optional(),
});
export type OrderLineInput = z.infer<typeof OrderLineInputSchema>;

/**
 * Prices are never accepted from the client: lines carry only ids and quantities.
 * Unknown keys (like "price") are rejected.
 */
export const PublicOrderBodySchema = z
  .object({
    items: z.array(OrderLineInputSchema.strict()).min(1).max(MAX_ITEMS_PER_ORDER),
    note: text(300).optional(),
    /** idempotency key generated by the phone; a retry with the same key returns the same order */
    client_order_id: z.string().trim().min(8).max(64).optional(),
  })
  .strict();
export type PublicOrderBody = z.infer<typeof PublicOrderBodySchema>;

export const PublicOrderResponseSchema = z.object({
  order: PublicOrderSchema,
  session_id: Id,
  /** token bound to the (possibly new) session; the phone must use it from now on */
  session_token: z.string(),
  expires_at: EpochMs,
});

export const PublicOrdersResponseSchema = z.object({
  session_id: Id.nullable(),
  table: z.object({ id: Id, label: z.string() }),
  orders: z.array(PublicOrderSchema),
});

export const PublicCallBodySchema = z.object({ type: CallTypeSchema }).strict();
export const PublicCallResponseSchema = z.object({ call: CallSchema });

export const StaffListResponseSchema = z.object({ staff: z.array(StaffSummarySchema) });

export const LoginBodySchema = z.object({ user_id: Id, pin: PinSchema }).strict();
export type LoginBody = z.infer<typeof LoginBodySchema>;
export const LoginResponseSchema = z.object({
  token: z.string(),
  expires_at: EpochMs,
  user: StaffSummarySchema,
  permissions: z.array(PermissionSchema),
});
export type LoginResponse = z.infer<typeof LoginResponseSchema>;
export const MeResponseSchema = z.object({
  user: StaffSummarySchema,
  permissions: z.array(PermissionSchema),
  expires_at: EpochMs,
  pin_is_default: z.boolean(),
});

export const TablesResponseSchema = z.object({ tables: z.array(TableSchema) });

export const OrdersQuerySchema = z.object({
  /** comma separated statuses, e.g. new,preparing */
  status: z.string().regex(/^[a-z_]+(,[a-z_]+)*$/).optional(),
  /** "current" (default) = open business day, "all", or a business_day_id */
  day: z.string().max(64).optional(),
  /** only orders updated after this epoch ms (reconnect catch-up) */
  since: z.coerce.number().int().min(0).optional(),
  session_id: Id.optional(),
  table_id: Id.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
export const OrdersResponseSchema = z.object({ orders: z.array(OrderSchema), server_time: EpochMs });
export const OrderResponseSchema = z.object({ order: OrderSchema });

export const StaffOrderBodySchema = z
  .object({
    table_id: Id.nullable().optional(),
    type: OrderTypeSchema.optional(),
    items: z.array(OrderLineInputSchema.strict()).min(1).max(100),
    note: text(300).optional(),
    client_order_id: z.string().trim().min(8).max(64).optional(),
  })
  .strict();
export type StaffOrderBody = z.infer<typeof StaffOrderBodySchema>;

export const ReasonBodySchema = z.object({ reason: z.string().trim().min(2).max(200) }).strict();
export const OrderStatusBodySchema = z.object({ status: z.enum(['preparing', 'ready', 'served']) }).strict();

export const SessionCloseResponseSchema = z.object({ session: SessionSchema, table: TableSchema });

export const CallsQuerySchema = z.object({ status: z.enum(['open', 'all']).optional() });
export const CallsResponseSchema = z.object({ calls: z.array(CallSchema) });
export const CallResponseSchema = z.object({ call: CallSchema });

export const AvailabilityBodySchema = z.object({ available: z.boolean() }).strict();

export const CategoryCreateSchema = z
  .object({
    name_en: name,
    name_ur: nameOptional.optional(),
    sort: z.number().int().optional(),
    active: z.boolean().optional(),
    printer_id: Id.nullable().optional(),
  })
  .strict();
export const CategoryUpdateSchema = CategoryCreateSchema.partial().strict();
export const CategoriesResponseSchema = z.object({ categories: z.array(CategorySchema) });
export const CategoryResponseSchema = z.object({ category: CategorySchema });

const TagsInput = z.array(ItemTagSchema).max(5);
export const ItemCreateSchema = z
  .object({
    category_id: Id,
    name_en: name,
    name_ur: nameOptional.optional(),
    desc_en: text(300).optional(),
    desc_ur: text(300).optional(),
    base_price: Paisa,
    tags: TagsInput.optional(),
    available: z.boolean().optional(),
    sort: z.number().int().optional(),
  })
  .strict();
export const ItemUpdateSchema = ItemCreateSchema.partial().strict();
export const ItemsResponseSchema = z.object({ items: z.array(ItemSchema) });
export const ItemResponseSchema = z.object({ item: ItemSchema });

export const VariantCreateSchema = z
  .object({ item_id: Id, name_en: name, name_ur: nameOptional.optional(), price: Paisa, sort: z.number().int().optional() })
  .strict();
export const VariantUpdateSchema = VariantCreateSchema.omit({ item_id: true }).partial().strict();
export const VariantResponseSchema = z.object({ variant: VariantSchema });

export const AddonCreateSchema = z
  .object({
    item_id: Id,
    name_en: name,
    name_ur: nameOptional.optional(),
    price: Paisa,
    max_qty: z.number().int().min(1).max(20).optional(),
    available: z.boolean().optional(),
  })
  .strict();
export const AddonUpdateSchema = AddonCreateSchema.omit({ item_id: true }).partial().strict();
export const AddonResponseSchema = z.object({ addon: AddonSchema });

export const TableCreateSchema = z
  .object({
    label: z.string().trim().min(1).max(20).regex(/^[\p{L}\p{N} _-]+$/u, 'letters, numbers, space, - and _ only'),
    area: text(40).optional(),
    seats: z.number().int().min(1).max(50).optional(),
    sort: z.number().int().optional(),
  })
  .strict();
export const TableUpdateSchema = TableCreateSchema.partial().strict();
export const AdminTablesResponseSchema = z.object({ tables: z.array(AdminTableSchema) });
export const AdminTableResponseSchema = z.object({ table: AdminTableSchema });

export const QrCardSchema = z.object({
  table_id: Id,
  label: z.string(),
  area: z.string(),
  menu_url: z.string(),
  menu_qr_svg: z.string(),
  wifi_string: z.string().nullable(),
  wifi_qr_svg: z.string().nullable(),
});
export const QrCardsResponseSchema = z.object({
  restaurant_name: z.string(),
  restaurant_name_ur: z.string(),
  wifi_ssid: z.string(),
  server_url: z.string(),
  cards: z.array(QrCardSchema),
});
export type QrCard = z.infer<typeof QrCardSchema>;

export const UserCreateSchema = z.object({ name, role: RoleSchema, pin: PinSchema, active: z.boolean().optional() }).strict();
export const UserUpdateSchema = z
  .object({ name, role: RoleSchema, pin: PinSchema, active: z.boolean() })
  .partial()
  .strict();
export const UsersResponseSchema = z.object({ users: z.array(UserSchema) });
export const UserResponseSchema = z.object({ user: UserSchema });

export const SettingsResponseSchema = z.object({ settings: SettingsSchema });

export const SystemInfoResponseSchema = z.object({
  app: z.string(),
  version: z.string(),
  ip_addresses: z.array(z.string()),
  port: z.number().int(),
  server_url: z.string(),
  data_dir: z.string(),
  uptime_s: z.number().int(),
  server_time: EpochMs,
  license: z.object({ status: z.string(), edition: z.string() }),
  devices: z.array(DeviceSchema),
  ws_clients: z.number().int(),
});

export const DevicesResponseSchema = z.object({ devices: z.array(DeviceSchema) });
export const DeviceResponseSchema = z.object({ device: DeviceSchema });

export const PingResponseSchema = z.object({ ok: z.literal(true), server_time: EpochMs, version: z.string(), app: z.string() });
export const OkResponseSchema = z.object({ ok: z.literal(true) });
export const ImageResponseSchema = z.object({ image_url: z.string(), bytes: z.number().int(), width: z.number().int(), height: z.number().int() });

/** Test-only API (enabled with QRMENU_TEST_API=1; Android host: debug builds only). */
export const TestResetBodySchema = z
  .object({
    seed: z.enum(['demo', 'empty']).optional(),
    limits: z
      .object({
        order_interval_ms: z.number().int().min(0).optional(),
        calls_per_hour: z.number().int().min(0).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export const TestClockBodySchema = z.object({ advance_ms: z.number().int().min(0) }).strict();
