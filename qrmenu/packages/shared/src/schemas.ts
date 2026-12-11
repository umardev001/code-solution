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
/** language of printed slips (KOT and bill) */
export const SlipLangSchema = z.enum(['en', 'ur', 'both']);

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
  'BILL_UNPAID',
  'BILL_PAID',
  'DISCOUNT_LIMIT',
  'OPEN_TABLES',
  'BACKUP_INVALID',
  'BACKUP_TOO_NEW',
  'BACKUP_FOLDER',
  'SETUP_DONE',
  'TABLE_OCCUPIED',
  'BILL_EXISTS',
  'LICENSE_INVALID',
  'LICENSE_EXPIRED',
  'LICENSE_LIMIT',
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
  BILL_UNPAID: 409,
  BILL_PAID: 409,
  DISCOUNT_LIMIT: 403,
  OPEN_TABLES: 409,
  BACKUP_INVALID: 400,
  BACKUP_TOO_NEW: 409,
  BACKUP_FOLDER: 400,
  SETUP_DONE: 409,
  TABLE_OCCUPIED: 409,
  BILL_EXISTS: 409,
  LICENSE_INVALID: 400,
  LICENSE_EXPIRED: 402,
  LICENSE_LIMIT: 403,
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
  slip_lang: SlipLangSchema,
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
    slip_lang: SlipLangSchema,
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
  /** kitchen station (Grill, Pizza, Drinks); "" = none. Kitchen screens can show one station. */
  station: z.string(),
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
  /** null for a takeaway / delivery ticket made at the counter (Phase 5) */
  table_id: Id.nullable(),
  opened_at: EpochMs,
  closed_at: EpochMs.nullable(),
  status: SessionStatusSchema,
  session_code: z.string(),
  guests: z.number().int().nullable(),
  waiter_id: Id.nullable(),
  /** dine_in = a table; takeaway / delivery = a counter ticket */
  kind: OrderTypeSchema,
  customer_name: z.string(),
  customer_phone: z.string(),
  customer_address: z.string(),
  /** set when this table was merged into another table's session */
  merged_into: Id.nullable(),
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
  /** kitchen station of the item's category when it was ordered ("" = none) */
  station: z.string(),
  /** kitchen ticked this item as ready (item-level KDS) */
  ready_at: EpochMs.nullable(),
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
  /** takeaway / delivery: the customer's name from the counter ticket */
  customer_name: z.string().nullable(),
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
  /** only orders with at least one item of this kitchen station */
  station: z.string().trim().min(1).max(30).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
export const OrdersResponseSchema = z.object({ orders: z.array(OrderSchema), server_time: EpochMs });
export const OrderResponseSchema = z.object({ order: OrderSchema });

/** takeaway / delivery customer (delivery needs phone and address) */
export const CustomerInfoSchema = z
  .object({
    name: text(80).optional(),
    phone: z.string().trim().regex(/^[0-9+\- ]{0,20}$/, 'phone: digits only').optional(),
    address: text(300).optional(),
  })
  .strict();
export type CustomerInfo = z.infer<typeof CustomerInfoSchema>;

export const StaffOrderBodySchema = z
  .object({
    table_id: Id.nullable().optional(),
    type: OrderTypeSchema.optional(),
    /** add to an open takeaway / delivery ticket instead of opening a new one */
    session_id: Id.optional(),
    customer: CustomerInfoSchema.optional(),
    items: z.array(OrderLineInputSchema.strict()).min(1).max(100),
    note: text(300).optional(),
    client_order_id: z.string().trim().min(8).max(64).optional(),
  })
  .strict();
export type StaffOrderBody = z.infer<typeof StaffOrderBodySchema>;

export const ReasonBodySchema = z.object({ reason: z.string().trim().min(2).max(200) }).strict();
export const OrderStatusBodySchema = z.object({ status: z.enum(['preparing', 'ready', 'served']) }).strict();

export const SessionCloseResponseSchema = z.object({ session: SessionSchema, table: TableSchema.nullable() });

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
    station: text(30).optional(),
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

/** The server phone of the Android host (Version A): battery and network, for the staff-screen warnings (spec Section 8). */
// ---------- licensing + trial (Phase 5, spec "Selling") ----------
/** lite = Version A (Android phone server), pro = Version B (PC server). A pro license also runs on a phone. */
export const LicenseEditionSchema = z.enum(['lite', 'pro']);
export type LicenseEdition = z.infer<typeof LicenseEditionSchema>;
export const LicenseStateSchema = z.enum(['trial', 'active', 'trial_expired', 'expired']);
export type LicenseState = z.infer<typeof LicenseStateSchema>;
/** days of the free trial (all features) */
export const TRIAL_DAYS = 14;
/** a license key: "QRM1." + base64url(payload JSON) + "." + base64url(Ed25519 signature of the payload bytes) */
export const LICENSE_KEY_PREFIX = 'QRM1.';
/** what the license tool signs */
export const LicensePayloadSchema = z
  .object({
    v: z.literal(1),
    /** random id of this license (for support) */
    id: z.string().min(4).max(40),
    /** device code the customer sent on WhatsApp */
    device: z.string().regex(/^QRM-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/),
    edition: LicenseEditionSchema,
    /** most tables allowed; 0 = no limit */
    tables: z.number().int().min(0).max(10000),
    /** last day the license works (YYYY-MM-DD, UTC); null = lifetime */
    expires: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    /** feature flags, so later editions can sell features separately */
    features: z.array(z.string().max(40)).max(50),
    customer: z.string().max(120),
    issued: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .strict();
export type LicensePayload = z.infer<typeof LicensePayloadSchema>;

/** Short license state every staff screen may read (banner: trial days left / expired). */
export const LicenseStatusSchema = z.object({
  status: LicenseStateSchema,
  /** false when the trial or the license is over: new orders stop, bills / payments / backups / reports keep working */
  can_order: z.boolean(),
  edition: LicenseEditionSchema.nullable(),
  /** whole days left (trial or license); null = lifetime license */
  days_left: z.number().int().nullable(),
  trial_ends_at: EpochMs.nullable(),
  expires_at: EpochMs.nullable(),
  /** most tables; null = no limit */
  tables_limit: z.number().int().nullable(),
  customer: z.string().nullable(),
});
export type LicenseStatus = z.infer<typeof LicenseStatusSchema>;

export const AdminLicenseResponseSchema = LicenseStatusSchema.extend({
  /** send this to IronicXsoft to get a license key */
  device_code: z.string(),
  license_id: z.string().nullable(),
  features: z.array(z.string()),
  tables_used: z.number().int(),
  /** false when this build has no public key yet (only the trial works) */
  key_configured: z.boolean(),
  platform: z.enum(['pc', 'android']),
  accepted_editions: z.array(LicenseEditionSchema),
  activated_at: EpochMs.nullable(),
});
export type AdminLicense = z.infer<typeof AdminLicenseResponseSchema>;
export const LicenseActivateBodySchema = z.object({ key: z.string().trim().min(20).max(4000) }).strict();
/** test only: trust this Ed25519 public key (base64 of the 32 raw bytes) as well */
export const TestLicenseKeyBodySchema = z.object({ public_key: z.string().min(40).max(64) }).strict();

export const HostStatusSchema = z.object({
  platform: z.string(),
  /** 0-100, null when unknown */
  battery_pct: z.number().int().min(0).max(100).nullable(),
  charging: z.boolean(),
  /** below 20% and not charging: every staff screen shows a warning */
  battery_low: z.boolean(),
  ip_addresses: z.array(z.string()),
  /** the LAN IP changed since the server started: printed QR cards point to the old one */
  ip_changed: z.boolean(),
  previous_ip: z.string().nullable(),
  wifi_connected: z.boolean(),
  updated_at: EpochMs,
});
export type HostStatus = z.infer<typeof HostStatusSchema>;

export const SystemInfoResponseSchema = z.object({
  app: z.string(),
  version: z.string(),
  ip_addresses: z.array(z.string()),
  port: z.number().int(),
  server_url: z.string(),
  data_dir: z.string(),
  uptime_s: z.number().int(),
  server_time: EpochMs,
  license: LicenseStatusSchema,
  devices: z.array(DeviceSchema),
  ws_clients: z.number().int(),
  /** only on the Android host */
  host: HostStatusSchema.nullable().optional(),
});

export const DevicesResponseSchema = z.object({ devices: z.array(DeviceSchema) });
export const DeviceResponseSchema = z.object({ device: DeviceSchema });

export const PingResponseSchema = z.object({ ok: z.literal(true), server_time: EpochMs, version: z.string(), app: z.string() });
export const OkResponseSchema = z.object({ ok: z.literal(true) });
export const ImageResponseSchema = z.object({ image_url: z.string(), bytes: z.number().int(), width: z.number().int(), height: z.number().int() });

/** Test-only API (enabled with QRMENU_TEST_API=1; Android host: debug builds only). */
export const TestResetBodySchema = z
  .object({
    /** demo = fixture; empty = no data at all; fresh = like a first start (Owner PIN 1234, setup wizard needed) */
    seed: z.enum(['demo', 'empty', 'fresh']).optional(),
    limits: z
      .object({
        order_interval_ms: z.number().int().min(0).optional(),
        calls_per_hour: z.number().int().min(0).optional(),
        /** first retry delay of a failed print job (default 3000 ms) */
        print_retry_ms: z.number().int().min(10).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export const TestHostStatusBodySchema = HostStatusSchema.omit({ updated_at: true }).strict();
export const TestClockBodySchema = z.object({ advance_ms: z.number().int().min(0) }).strict();

// =====================================================================
// Phase 2: printers, print jobs, bills, payments, business days, reports
// =====================================================================

// ---------- printing ----------
export const PrinterConnectionSchema = z.enum(['lan', 'usb', 'bluetooth']);
/**
 * kitchen = KOT printer (categories without a printer also go to the first one),
 * bar = KOT printer that only gets the categories pointed at it,
 * bill = bills / day report, all = one printer for everything (small restaurant).
 */
export const PrinterUseSchema = z.enum(['kitchen', 'bar', 'bill', 'all']);
export const PaperWidthSchema = z.union([z.literal(58), z.literal(80)]);
export const PrinterStatusSchema = z.enum(['online', 'offline', 'unknown']);
export const PrintJobKindSchema = z.enum(['kot', 'bill', 'test', 'report', 'drawer']);
/** queued = waiting (may already have failed attempts; retried until the printer is back) */
export const PrintJobStatusSchema = z.enum(['queued', 'printing', 'done', 'failed', 'cancelled']);
export const SlipAlignSchema = z.enum(['left', 'center', 'right']);
export const SlipSizeSchema = z.enum(['sm', 'md', 'lg', 'xl']);

/** A printed slip as layout blocks. Stored in print_jobs.payload; any server renders it to a bitmap. */
export const SlipBlockSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('text'),
    text: z.string().max(2000),
    size: SlipSizeSchema.optional(),
    bold: z.boolean().optional(),
    align: SlipAlignSchema.optional(),
    /** white text on a black box (KOT notes, ADD-ON heading) */
    invert: z.boolean().optional(),
  }),
  z.object({
    t: z.literal('row'),
    cols: z.array(z.object({ text: z.string().max(500), w: z.number().min(0).max(1), align: SlipAlignSchema.optional() })).min(1).max(5),
    size: SlipSizeSchema.optional(),
    bold: z.boolean().optional(),
  }),
  z.object({ t: z.literal('line'), style: z.enum(['solid', 'dashed', 'double']).optional() }),
  z.object({ t: z.literal('space'), h: z.number().int().min(1).max(200) }),
  z.object({ t: z.literal('logo') }),
]);
export type SlipBlock = z.infer<typeof SlipBlockSchema>;

export const SlipDocSchema = z.object({
  v: z.literal(1),
  kind: PrintJobKindSchema,
  paper: PaperWidthSchema,
  title: z.string(),
  blocks: z.array(SlipBlockSchema).max(1000),
  cut: z.boolean(),
  /** open the cash drawer (ESC p) after printing */
  drawer: z.boolean(),
});
export type SlipDoc = z.infer<typeof SlipDocSchema>;

export const PrinterSchema = z.object({
  id: Id,
  name: z.string(),
  connection: PrinterConnectionSchema,
  address: z.string(),
  paper_width: PaperWidthSchema,
  use_for: PrinterUseSchema,
  active: z.boolean(),
  open_drawer: z.boolean(),
  status: PrinterStatusSchema,
  last_error: z.string().nullable(),
  last_ok_at: EpochMs.nullable(),
  last_fail_at: EpochMs.nullable(),
  /** jobs waiting for this printer */
  queued: z.number().int().min(0),
  category_ids: z.array(Id),
});
export type Printer = z.infer<typeof PrinterSchema>;

const printerAddress = z.string().trim().max(120);
export const PrinterCreateSchema = z
  .object({
    name,
    connection: PrinterConnectionSchema,
    /** lan: 192.168.1.50 or 192.168.1.50:9100 · usb: Windows printer name (or /dev/usb/lp0) · bluetooth: AA:BB:CC:DD:EE:FF */
    address: printerAddress,
    paper_width: PaperWidthSchema.optional(),
    use_for: PrinterUseSchema.optional(),
    active: z.boolean().optional(),
    open_drawer: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const msg = printerAddressProblem(v.connection, v.address);
    if (msg) ctx.addIssue({ code: 'custom', path: ['address'], message: msg });
  });
export const PrinterUpdateSchema = z
  .object({
    name,
    connection: PrinterConnectionSchema,
    address: printerAddress,
    paper_width: PaperWidthSchema,
    use_for: PrinterUseSchema,
    active: z.boolean(),
    open_drawer: z.boolean(),
  })
  .partial()
  .strict();

/** Checks a printer address for its connection type; returns a message or null. */
export function printerAddressProblem(connection: z.infer<typeof PrinterConnectionSchema>, address: string): string | null {
  const a = address.trim();
  if (connection === 'lan') {
    const m = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(a);
    if (!m) return 'LAN printer address like 192.168.1.50 or 192.168.1.50:9100';
    if (m[2] && (Number(m[2]) < 1 || Number(m[2]) > 65535)) return 'Port must be 1-65535';
    return null;
  }
  if (connection === 'bluetooth') {
    return /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(a) ? null : 'Bluetooth address like 00:11:22:AA:BB:CC';
  }
  return a.length > 0 ? null : 'Printer name as shown in Windows (or a device path like /dev/usb/lp0)';
}

export const PrintJobSchema = z.object({
  id: Id,
  printer_id: Id.nullable(),
  printer_name: z.string().nullable(),
  kind: PrintJobKindSchema,
  title: z.string(),
  status: PrintJobStatusSchema,
  attempts: z.number().int().min(0),
  last_error: z.string().nullable(),
  ref_type: z.enum(['order', 'bill', 'day', 'printer']).nullable(),
  ref_id: Id.nullable(),
  created_by: Id.nullable(),
  created_at: EpochMs,
  updated_at: EpochMs,
  printed_at: EpochMs.nullable(),
  slip: SlipDocSchema,
});
export type PrintJob = z.infer<typeof PrintJobSchema>;

export const PrintersResponseSchema = z.object({ printers: z.array(PrinterSchema) });
export const PrinterResponseSchema = z.object({ printer: PrinterSchema });
export const PrintJobsQuerySchema = z.object({
  status: z.string().regex(/^[a-z]+(,[a-z]+)*$/).optional(),
  printer_id: Id.optional(),
  kind: PrintJobKindSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
export const PrintJobsResponseSchema = z.object({ jobs: z.array(PrintJobSchema), printers: z.array(PrinterSchema) });
export const PrintJobResponseSchema = z.object({ job: PrintJobSchema });
export const PrinterRetryResponseSchema = z.object({ printer: PrinterSchema, retried: z.number().int().min(0) });

// ---------- bills and payments ----------
export const PaymentMethodSchema = z.enum(['cash', 'card', 'jazzcash', 'easypaisa', 'bank']);
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>;
export const PAYMENT_METHODS = PaymentMethodSchema.options;
/** open = printed, waiting for payment · paid · void (cancelled by a Manager, number is kept) */
export const BillStatusSchema = z.enum(['open', 'paid', 'void']);
export const DiscountTypeSchema = z.enum(['percent', 'amount']);

export const DiscountInputSchema = z
  .object({
    type: DiscountTypeSchema,
    /** percent: basis points (1000 = 10%) · amount: paisa */
    value: z.number().int().min(0).max(100_000_000_00),
  })
  .strict()
  .refine((d) => d.type !== 'percent' || d.value <= 10000, { message: 'Percent discount is at most 100%', path: ['value'] });
export type DiscountInput = z.infer<typeof DiscountInputSchema>;

export const BillLineSchema = z.object({
  item_id: Id,
  name_en: z.string(),
  name_ur: z.string(),
  variant_en: z.string().nullable(),
  variant_ur: z.string().nullable(),
  addons: z.array(z.object({ name_en: z.string(), name_ur: z.string(), qty: z.number().int().min(1) })),
  qty: z.number().int().min(1),
  unit_price: Paisa,
  amount: Paisa,
});
export type BillLine = z.infer<typeof BillLineSchema>;

export const BillBreakdownSchema = z.object({
  subtotal: Paisa,
  discount_type: DiscountTypeSchema.nullable(),
  discount_value: z.number().int().min(0),
  discount_amount: Paisa,
  net_subtotal: Paisa,
  service_charge: Paisa,
  tax: Paisa,
  tax_included: Paisa,
  tax_added: Paisa,
  gross_total: Paisa,
  rounding: SignedPaisa,
  total: Paisa,
});
export type BillBreakdownDto = z.infer<typeof BillBreakdownSchema>;

export const BillRatesSchema = z.object({
  tax_rate_bp: BasisPoints,
  tax_inclusive: z.boolean(),
  tax_on_service_charge: z.boolean(),
  service_charge_bp: BasisPoints,
  rounding: RoundingSchema,
});

export const PaymentSchema = z.object({
  id: Id,
  bill_id: Id,
  method: PaymentMethodSchema,
  amount: Paisa,
  /** cash handed over by the customer (diya hua) */
  tendered: Paisa.nullable(),
  /** change given back (wapas) */
  change: Paisa,
  reference: z.string(),
  received_by: Id.nullable(),
  received_by_name: z.string().nullable(),
  created_at: EpochMs,
});
export type Payment = z.infer<typeof PaymentSchema>;

export const BillSchema = BillBreakdownSchema.extend({
  id: Id,
  bill_no: z.number().int().min(1),
  session_id: Id.nullable(),
  table_id: Id.nullable(),
  table_label: z.string().nullable(),
  business_day_id: Id,
  order_type: OrderTypeSchema,
  order_ids: z.array(Id),
  order_nos: z.array(z.number().int()),
  status: BillStatusSchema,
  lines: z.array(BillLineSchema),
  rates: BillRatesSchema,
  discount_reason: z.string().nullable(),
  discount_by: Id.nullable(),
  waiter_name: z.string().nullable(),
  created_by: Id.nullable(),
  created_by_name: z.string().nullable(),
  created_at: EpochMs,
  updated_at: EpochMs,
  printed_count: z.number().int().min(0),
  paid_at: EpochMs.nullable(),
  void_reason: z.string().nullable(),
  payments: z.array(PaymentSchema),
  paid: Paisa,
  balance: Paisa,
});
export type Bill = z.infer<typeof BillSchema>;

export const BillPreviewQuerySchema = z.object({
  discount_type: DiscountTypeSchema.optional(),
  discount_value: z.coerce.number().int().min(0).optional(),
});

export const BillPreviewResponseSchema = z.object({
  session: SessionSchema,
  table: z.object({ id: Id, label: z.string() }).nullable(),
  orders: z.array(OrderSchema),
  lines: z.array(BillLineSchema),
  breakdown: BillBreakdownSchema,
  rates: BillRatesSchema,
  /** the bill already made for this session (open or paid), if any */
  bill: BillSchema.nullable(),
  /** orders still waiting for approval (must be approved or rejected before billing) */
  pending_orders: z.number().int(),
  /** orders still in the kitchen */
  active_orders: z.number().int(),
  /** highest discount (basis points of subtotal) this user may give alone; null = no limit */
  discount_limit_bp: BasisPoints.nullable(),
});
export type BillPreview = z.infer<typeof BillPreviewResponseSchema>;

export const ApprovalSchema = z.object({ user_id: Id, pin: PinSchema }).strict();
export const BillCreateBodySchema = z
  .object({
    discount: DiscountInputSchema.nullable().optional(),
    discount_reason: text(200).optional(),
    /** Owner (or Manager within the manager limit) approves a discount above the cashier's limit */
    approval: ApprovalSchema.optional(),
    /** queue the bill on the bill printer (default true) */
    print: z.boolean().optional(),
  })
  .strict();
export type BillCreateBody = z.infer<typeof BillCreateBodySchema>;

export const BillResponseSchema = z.object({
  bill: BillSchema,
  session: SessionSchema.nullable(),
  print_job: PrintJobSchema.nullable(),
});

export const PaymentBodySchema = z
  .object({
    method: PaymentMethodSchema,
    amount: Paisa.refine((v) => v > 0, 'Amount must be more than 0'),
    tendered: Paisa.optional(),
    reference: text(60).optional(),
  })
  .strict();
export type PaymentBody = z.infer<typeof PaymentBodySchema>;

export const PaymentResponseSchema = z.object({
  bill: BillSchema,
  payment: PaymentSchema,
  session: SessionSchema.nullable(),
  /** true when this payment completed the bill. The session closes too, unless orders are still in the kitchen. */
  completed: z.boolean(),
});

export const BillPrintBodySchema = z.object({}).strict();
export const BillVoidBodySchema = ReasonBodySchema;
export const BillsQuerySchema = z.object({
  day: z.string().max(64).optional(),
  status: BillStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
export const BillsResponseSchema = z.object({ bills: z.array(BillSchema) });

// ---------- business days ----------
export const PaymentTotalsSchema = z.object({ cash: Paisa, card: Paisa, jazzcash: Paisa, easypaisa: Paisa, bank: Paisa });

export const SalesTotalsSchema = z.object({
  orders: z.number().int(),
  cancelled_orders: z.number().int(),
  cancelled_amount: Paisa,
  bills: z.number().int(),
  void_bills: z.number().int(),
  subtotal: Paisa,
  discount: Paisa,
  service_charge: Paisa,
  tax: Paisa,
  rounding: SignedPaisa,
  total: Paisa,
  payments: PaymentTotalsSchema,
  payments_total: Paisa,
  average_bill: Paisa,
  unpaid_bills: z.number().int(),
  unpaid_amount: Paisa,
  first_bill_no: z.number().int().nullable(),
  last_bill_no: z.number().int().nullable(),
});
export type SalesTotals = z.infer<typeof SalesTotalsSchema>;

export const DayTotalsSchema = SalesTotalsSchema.extend({
  opening_cash: Paisa,
  /** opening cash + cash payments - change is already excluded (payments store the applied amount) */
  cash_expected: Paisa,
  closing_cash: Paisa.nullable(),
  /** closing - expected (negative = short) */
  cash_difference: SignedPaisa.nullable(),
  open_sessions: z.number().int(),
});
export type DayTotals = z.infer<typeof DayTotalsSchema>;

export const BusinessDaySchema = z.object({
  id: Id,
  opened_at: EpochMs,
  opened_by: Id.nullable(),
  opened_by_name: z.string().nullable(),
  closed_at: EpochMs.nullable(),
  closed_by: Id.nullable(),
  closed_by_name: z.string().nullable(),
  opening_cash: Paisa,
  closing_cash: Paisa.nullable(),
  note: z.string(),
  /** live totals for the open day, frozen totals once closed */
  totals: DayTotalsSchema,
});
export type BusinessDay = z.infer<typeof BusinessDaySchema>;

export const DayOpenBodySchema = z.object({ opening_cash: Paisa.optional() }).strict();
export const DayCloseBodySchema = z
  .object({
    /** cash counted in the drawer */
    closing_cash: Paisa,
    note: text(300).optional(),
    /** print the day report on the bill printer (default true) */
    print: z.boolean().optional(),
  })
  .strict();
export const DayResponseSchema = z.object({ day: BusinessDaySchema });
export const DayCurrentResponseSchema = z.object({ day: BusinessDaySchema.nullable() });
export const DayCloseResponseSchema = z.object({ day: BusinessDaySchema, print_job: PrintJobSchema.nullable() });
export const DaysQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(366).optional() });
export const DaysResponseSchema = z.object({ days: z.array(BusinessDaySchema) });

// ---------- reports ----------
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'date like 2026-01-31')
  .refine((s) => {
    const [y, m, d] = s.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  }, 'not a real date');
export const ReportQuerySchema = z.object({
  /** "current" (default when no dates) or a business_day_id */
  day: z.string().max(64).optional(),
  /** business days opened on or after this local date */
  from: isoDate.optional(),
  /** business days opened on or before this local date */
  to: isoDate.optional(),
  format: z.enum(['json', 'csv']).optional(),
});
export const ReportRangeSchema = z.object({
  day_ids: z.array(Id),
  from: z.string().nullable(),
  to: z.string().nullable(),
  /** server time zone used for dates and hours */
  utc_offset_minutes: z.number().int(),
});
export const SummaryReportSchema = z.object({
  range: ReportRangeSchema,
  totals: SalesTotalsSchema,
  by_type: z.array(z.object({ type: OrderTypeSchema, bills: z.number().int(), total: Paisa })),
  days: z.array(z.object({ id: Id, opened_at: EpochMs, closed_at: EpochMs.nullable(), bills: z.number().int(), total: Paisa })),
});
export type SummaryReport = z.infer<typeof SummaryReportSchema>;
export const ItemsReportSchema = z.object({
  range: ReportRangeSchema,
  items: z.array(
    z.object({ item_id: Id, name_en: z.string(), name_ur: z.string(), category: z.string(), qty: z.number().int(), amount: Paisa }),
  ),
  categories: z.array(z.object({ category: z.string(), qty: z.number().int(), amount: Paisa })),
  /** sum of item amounts = sum of bill subtotals (before discount) */
  total_amount: Paisa,
});
export type ItemsReport = z.infer<typeof ItemsReportSchema>;

// ---------- backup and restore (Phase 3, spec Sections 8 and 9) ----------
/** A backup is one zip file: manifest.json + qrmenu.db (SQLite) + uploads/ (photos, logo). */
export const BACKUP_EXT = '.qrbackup';
export const BACKUP_APP_NAME = 'IronicXsoft QR Menu';
export const BACKUP_FORMAT = 1;
/** automatic backups: every 2 hours (when something changed) and at every day close; keep the last 30 */
export const BACKUP_KEEP = 30;
export const BACKUP_AUTO_EVERY_MS = 2 * 60 * 60 * 1000;
/** largest backup file a restore accepts */
export const BACKUP_MAX_BYTES = 512 * 1024 * 1024;

export const BackupReasonSchema = z.enum(['manual', 'auto', 'day-close', 'before-restore', 'before-update']);
export type BackupReason = z.infer<typeof BackupReasonSchema>;
/** file name: qrmenu-YYYYMMDD-HHMMSS[-n]-<reason>.qrbackup (server local time) */
export const BACKUP_NAME_RE = /^qrmenu-(\d{8})-(\d{6})(?:-(\d{1,3}))?-(manual|auto|day-close|before-restore|before-update)\.qrbackup$/;

export const BackupSchema = z.object({
  name: z.string(),
  size: z.number().int(),
  created_at: EpochMs,
  reason: BackupReasonSchema,
});
export type Backup = z.infer<typeof BackupSchema>;
export const BackupsResponseSchema = z.object({
  /** newest first */
  backups: z.array(BackupSchema),
  /** folder on the server device that holds the backups */
  folder: z.string(),
  /** second folder that gets a copy of every backup ('' = none): USB drive or Google Drive desktop folder */
  extra_folder: z.string(),
  /** last problem with the extra folder, if any */
  extra_error: z.string().nullable(),
  keep: z.number().int(),
  auto_every_ms: z.number().int(),
  last_backup_at: EpochMs.nullable(),
});
export type BackupsResponse = z.infer<typeof BackupsResponseSchema>;
export const BackupResponseSchema = z.object({ backup: BackupSchema });
export const BackupFolderBodySchema = z.object({ extra_folder: z.string().trim().max(260) }).strict();
export const BackupManifestSchema = z.object({
  app: z.literal(BACKUP_APP_NAME),
  format: z.literal(BACKUP_FORMAT),
  schema_version: z.number().int().min(1),
  created_at: EpochMs,
  reason: BackupReasonSchema,
  /** 'node' (Version B PC) or 'android' (Version A host): a backup restores on either */
  host: z.string(),
  app_version: z.string(),
  restaurant_name: z.string(),
  counts: z.object({ orders: z.number().int(), bills: z.number().int(), items: z.number().int(), users: z.number().int() }),
});
export type BackupManifest = z.infer<typeof BackupManifestSchema>;
export const RestoreResponseSchema = z.object({
  ok: z.literal(true),
  restored: BackupManifestSchema,
  /** backup of the data that was replaced (to undo the restore) */
  safety_backup: z.string(),
});
export type RestoreResponse = z.infer<typeof RestoreResponseSchema>;

// ---------- first-start setup wizard (Phase 3, spec Section 9 step 4) ----------
export const SetupStatusResponseSchema = z.object({
  /** true until the wizard has been finished once */
  needed: z.boolean(),
  /** the wizard only runs on the server device itself (localhost), never from a phone */
  allowed: z.boolean(),
});
export type SetupStatus = z.infer<typeof SetupStatusResponseSchema>;
export const SetupBodySchema = z
  .object({
    restaurant_name: name,
    restaurant_name_ur: nameOptional.optional(),
    address: text(200).optional(),
    phone: text(40).optional(),
    /** tables 1..N are created (labels "1", "2", ...) */
    tables: z.number().int().min(1).max(200),
    owner_name: name.optional(),
    /** new Owner PIN: the default 1234 is not accepted */
    owner_pin: PinSchema.refine((p) => p !== '1234', 'Choose a PIN other than 1234'),
    wifi_ssid: text(32).optional(),
    wifi_password: text(63).optional(),
    wifi_type: WifiTypeSchema.optional(),
    default_lang: LangSchema.optional(),
    printers: z.array(PrinterCreateSchema).max(10).optional(),
    /** start with the sample menu (6 categories, 13 items) to edit later; only when the menu is empty */
    sample_menu: z.boolean().optional(),
  })
  .strict();
export type SetupBody = z.infer<typeof SetupBodySchema>;
export const SetupResponseSchema = LoginResponseSchema.extend({ tables_created: z.number().int() });

// =====================================================================
// Phase 5: table transfer / merge, takeaway / delivery, item-level KDS,
// stations, running bill, more reports, audit log
// =====================================================================

// ---------- table transfer / merge ----------
export const TableTransferBodySchema = z.object({ to_table_id: Id }).strict();
export const TableMergeBodySchema = z.object({ into_table_id: Id }).strict();
export const TableMoveResponseSchema = z.object({
  /** the session now running on the target table */
  session: SessionSchema,
  from_table: TableSchema,
  to_table: TableSchema,
  /** orders that moved */
  moved_orders: z.number().int(),
});
export type TableMoveResponse = z.infer<typeof TableMoveResponseSchema>;

// ---------- takeaway / delivery tickets ----------
export const SessionsQuerySchema = z.object({
  /** counter = takeaway + delivery (default) */
  kind: z.enum(['counter', 'takeaway', 'delivery', 'dine_in', 'all']).optional(),
  /** open (default) = not closed yet; today = also closed today */
  status: z.enum(['open', 'today']).optional(),
});
export const SessionBillSummarySchema = z.object({ id: Id, bill_no: z.number().int(), total: Paisa, status: BillStatusSchema, paid: Paisa, balance: Paisa });
export const SessionSummarySchema = SessionSchema.extend({
  table_label: z.string().nullable(),
  /** order number (day_no) of the first order: the token number for takeaway */
  ticket_no: z.number().int().nullable(),
  orders: z.number().int(),
  /** orders still in the kitchen (new / preparing) */
  active_orders: z.number().int(),
  /** orders ready and not handed over yet */
  ready_orders: z.number().int(),
  /** value of the ordered food (before discount / tax) */
  amount: Paisa,
  bill: SessionBillSummarySchema.nullable(),
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;
export const SessionsResponseSchema = z.object({ sessions: z.array(SessionSummarySchema) });

// ---------- item-level KDS, stations ----------
export const OrderItemReadyBodySchema = z.object({ ready: z.boolean() }).strict();
export const StationsResponseSchema = z.object({ stations: z.array(z.string()) });

// ---------- customer's running bill (GET /public/bill) ----------
export const PublicBillResponseSchema = z.object({
  /** running = still ordering; printed = bill made, waiting for payment; paid */
  status: z.enum(['empty', 'running', 'printed', 'paid']),
  bill_no: z.number().int().nullable(),
  lines: z.array(BillLineSchema),
  breakdown: BillBreakdownSchema,
  paid: Paisa,
  balance: Paisa,
  currency: z.string(),
  /** orders not ready yet are already on the bill */
  orders: z.number().int(),
});
export type PublicBill = z.infer<typeof PublicBillResponseSchema>;

// ---------- more reports ----------
export const HourlyReportSchema = z.object({
  range: ReportRangeSchema,
  /** 24 rows, hour 0-23 in the server's time zone */
  hours: z.array(
    z.object({
      hour: z.number().int().min(0).max(23),
      orders: z.number().int(),
      items: z.number().int(),
      /** paid bills by the hour they were paid */
      bills: z.number().int(),
      sales: Paisa,
    }),
  ),
  busiest_hour: z.number().int().nullable(),
});
export type HourlyReport = z.infer<typeof HourlyReportSchema>;

export const StaffReportSchema = z.object({
  range: ReportRangeSchema,
  staff: z.array(
    z.object({
      user_id: Id.nullable(),
      name: z.string(),
      role: RoleSchema.nullable(),
      /** orders taken by hand (waiter / counter) */
      orders: z.number().int(),
      order_amount: Paisa,
      /** QR orders this waiter approved */
      approved: z.number().int(),
      /** orders marked served */
      served: z.number().int(),
      bills: z.number().int(),
      payments: z.number().int(),
      payments_amount: Paisa,
      discounts: z.number().int(),
      discount_amount: Paisa,
      cancellations: z.number().int(),
      cancelled_amount: Paisa,
    }),
  ),
});
export type StaffReport = z.infer<typeof StaffReportSchema>;

export const CancelKindSchema = z.enum(['order_cancel', 'item_cancel', 'order_reject', 'bill_void', 'discount']);
export const CancellationsReportSchema = z.object({
  range: ReportRangeSchema,
  rows: z.array(
    z.object({
      at: EpochMs,
      kind: CancelKindSchema,
      /** "Order #12", "Bill #104" */
      ref: z.string(),
      table_label: z.string().nullable(),
      item: z.string().nullable(),
      amount: Paisa,
      reason: z.string().nullable(),
      by_id: Id.nullable(),
      by_name: z.string().nullable(),
    }),
  ),
  totals: z.array(z.object({ kind: CancelKindSchema, count: z.number().int(), amount: Paisa })),
});
export type CancellationsReport = z.infer<typeof CancellationsReportSchema>;

// ---------- audit log viewer ----------
export const AuditQuerySchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  user_id: Id.optional(),
  /** exact action ("order.cancel") or a group ("order.") */
  action: z.string().trim().regex(/^[a-z_]+\.?[a-z_]*$/).max(40).optional(),
  /** next page: entries older than this id */
  before: Id.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
export const AuditEntrySchema = z.object({
  id: Id,
  at: EpochMs,
  user_id: Id.nullable(),
  user_name: z.string().nullable(),
  user_role: RoleSchema.nullable(),
  action: z.string(),
  entity: z.string(),
  entity_id: z.string().nullable(),
  details: z.record(z.string(), z.unknown()),
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;
export const AuditResponseSchema = z.object({ entries: z.array(AuditEntrySchema), next_before: Id.nullable() });

// ---------- Phase 6 (pilot): support page, feedback, update check ----------
/** one line of the server's error log (5xx, print worker, backups, crashes) */
export const ErrorLogEntrySchema = z.object({
  at: EpochMs,
  level: z.enum(['error', 'warn']),
  /** "GET /api/v1/orders", "print", "backup", "process" */
  where: z.string(),
  message: z.string(),
});
export type ErrorLogEntry = z.infer<typeof ErrorLogEntrySchema>;

export const FeedbackCategorySchema = z.enum(['problem', 'idea', 'question']);
export const FeedbackSchema = z.object({
  id: Id,
  at: EpochMs,
  user_id: Id.nullable(),
  user_name: z.string().nullable(),
  user_role: RoleSchema.nullable(),
  category: FeedbackCategorySchema,
  text: z.string(),
  /** the screen it was sent from ("/kitchen") */
  screen: z.string(),
  app_version: z.string(),
});
export type Feedback = z.infer<typeof FeedbackSchema>;
export const FeedbackBodySchema = z
  .object({
    category: FeedbackCategorySchema,
    text: z.string().trim().min(3).max(2000),
    screen: z.string().trim().max(80).optional(),
  })
  .strict();
export const FeedbackResponseSchema = z.object({ feedback: FeedbackSchema });

/** a download link from the update feed: only http(s), never javascript: or file: */
const WebLink = z.string().max(500).regex(/^https?:\/\/[^\s"'<>]+$/i, 'must be an http(s) address');
/** what the update feed file on your website looks like (extra keys are ignored) */
export const UpdateFeedSchema = z.object({
  version: z.string().regex(/^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/),
  released: z.string().max(40).optional(),
  notes_en: z.string().max(4000).optional(),
  notes_ur: z.string().max(4000).optional(),
  url_pc: WebLink.optional(),
  url_android: WebLink.optional(),
  url: WebLink.optional(),
});
export type UpdateFeed = z.infer<typeof UpdateFeedSchema>;

export const UpdateInfoSchema = z.object({
  current: z.string(),
  /** false: no feed address in this build (UPDATE_FEED_URL / QRMENU_UPDATE_URL) */
  configured: z.boolean(),
  latest: z.string().nullable(),
  available: z.boolean(),
  released: z.string().nullable(),
  notes_en: z.string(),
  notes_ur: z.string(),
  /** download page for this platform (PC installer or Android APK) */
  url: z.string().nullable(),
  checked_at: EpochMs.nullable(),
  /** why the last check failed ("no internet" is normal in many restaurants) */
  error: z.string().nullable(),
});
export type UpdateInfo = z.infer<typeof UpdateInfoSchema>;
export const UpdateQuerySchema = z.object({ force: z.enum(['0', '1']).optional() });

export const SupportInfoSchema = z.object({
  app: z.string(),
  version: z.string(),
  platform: z.enum(['pc', 'android']),
  device_code: z.string(),
  license: LicenseStatusSchema,
  server_url: z.string(),
  ip_addresses: z.array(z.string()),
  port: z.number().int(),
  started_at: EpochMs,
  uptime_s: z.number().int(),
  server_time: EpochMs,
  schema_version: z.number().int(),
  db_bytes: z.number().int(),
  last_backup_at: EpochMs.nullable(),
  ws_clients: z.number().int(),
  counts: z.object({ tables: z.number().int(), items: z.number().int(), staff: z.number().int(), orders_today: z.number().int(), printers: z.number().int() }),
  /** newest first, at most 50 */
  errors: z.array(ErrorLogEntrySchema),
  /** newest first, at most 20 */
  feedback: z.array(FeedbackSchema),
  update: UpdateInfoSchema,
});
export type SupportInfo = z.infer<typeof SupportInfoSchema>;

/** test only */
export const TestErrorBodySchema = z
  .object({
    message: z.string().min(1).max(200),
    /** true (default): throw inside the handler, so the request ends 500 INTERNAL. false: log a warning and answer ok. */
    crash: z.boolean().optional(),
  })
  .strict();
export const TestUpdateFeedBodySchema = z
  .object({
    /** the feed the server should "download"; null = the check fails like with no internet */
    feed: z.record(z.string(), z.unknown()).nullable(),
    /** pretend this build has a feed address (default true) */
    configured: z.boolean().optional(),
  })
  .strict();
