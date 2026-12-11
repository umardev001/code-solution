/**
 * Versioned database migrations (spec Section 6). `PRAGMA user_version` holds the
 * applied version, so an update installed over an old version keeps all data and
 * only runs the new steps. Never edit a released migration: add a new one.
 */
export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial schema',
    sql: /* sql */ `
CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  restaurant_name TEXT NOT NULL DEFAULT 'My Restaurant',
  restaurant_name_ur TEXT NOT NULL DEFAULT '',
  logo_path TEXT,
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  ntn TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'Rs',
  tax_rate_bp INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  tax_inclusive INTEGER NOT NULL DEFAULT 0,
  tax_on_service_charge INTEGER NOT NULL DEFAULT 1,
  service_charge_bp INTEGER NOT NULL DEFAULT 0 CHECK (service_charge_bp BETWEEN 0 AND 10000),
  rounding INTEGER NOT NULL DEFAULT 0 CHECK (rounding IN (0, 100, 500, 1000)),
  order_approval TEXT NOT NULL DEFAULT 'off' CHECK (order_approval IN ('off', 'first', 'all')),
  languages TEXT NOT NULL DEFAULT '["en","ur"]',
  default_lang TEXT NOT NULL DEFAULT 'en',
  show_unavailable_items INTEGER NOT NULL DEFAULT 0,
  wifi_ssid TEXT NOT NULL DEFAULT '',
  wifi_password TEXT NOT NULL DEFAULT '',
  wifi_type TEXT NOT NULL DEFAULT 'WPA',
  discount_limits_json TEXT NOT NULL DEFAULT '{"cashier_bp":1000,"manager_bp":2500}',
  server_url TEXT NOT NULL DEFAULT '',
  bill_footer TEXT NOT NULL DEFAULT 'Shukriya! Phir tashreef laiye.',
  license_json TEXT NOT NULL DEFAULT '{}',
  menu_version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO settings (id) VALUES (1);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'cashier', 'waiter', 'kitchen')),
  pin_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  token_version INTEGER NOT NULL DEFAULT 1,
  pin_is_default INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER
);

CREATE TABLE printers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  connection TEXT NOT NULL CHECK (connection IN ('usb', 'lan', 'bluetooth')),
  address TEXT NOT NULL DEFAULT '',
  paper_width INTEGER NOT NULL DEFAULT 80 CHECK (paper_width IN (58, 80)),
  use_for TEXT NOT NULL DEFAULT 'kitchen',
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE tables (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  area TEXT NOT NULL DEFAULT '',
  seats INTEGER NOT NULL DEFAULT 4,
  qr_token TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'free' CHECK (status IN ('free', 'occupied', 'bill_printed')),
  current_session_id TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE UNIQUE INDEX tables_label_unique ON tables (label COLLATE NOCASE) WHERE deleted_at IS NULL;

CREATE TABLE table_sessions (
  id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL REFERENCES tables (id),
  opened_at INTEGER NOT NULL,
  closed_at INTEGER,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'bill_printed', 'closed')),
  session_code TEXT NOT NULL,
  guests INTEGER,
  waiter_id TEXT,
  closed_by TEXT
);
CREATE INDEX table_sessions_table ON table_sessions (table_id, closed_at);

CREATE TABLE categories (
  id TEXT PRIMARY KEY,
  name_en TEXT NOT NULL,
  name_ur TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  printer_id TEXT REFERENCES printers (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE items (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL REFERENCES categories (id),
  name_en TEXT NOT NULL,
  name_ur TEXT NOT NULL DEFAULT '',
  desc_en TEXT NOT NULL DEFAULT '',
  desc_ur TEXT NOT NULL DEFAULT '',
  base_price INTEGER NOT NULL CHECK (base_price >= 0),
  image_path TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  available INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX items_category ON items (category_id);

CREATE TABLE item_variants (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items (id) ON DELETE CASCADE,
  name_en TEXT NOT NULL,
  name_ur TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL CHECK (price >= 0),
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX item_variants_item ON item_variants (item_id);

CREATE TABLE item_addons (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items (id) ON DELETE CASCADE,
  name_en TEXT NOT NULL,
  name_ur TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL CHECK (price >= 0),
  max_qty INTEGER NOT NULL DEFAULT 1 CHECK (max_qty >= 1),
  available INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX item_addons_item ON item_addons (item_id);

CREATE TABLE business_days (
  id TEXT PRIMARY KEY,
  opened_at INTEGER NOT NULL,
  opened_by TEXT,
  closed_at INTEGER,
  closed_by TEXT,
  opening_cash INTEGER NOT NULL DEFAULT 0,
  closing_cash INTEGER,
  totals_json TEXT
);

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  session_id TEXT REFERENCES table_sessions (id),
  table_id TEXT REFERENCES tables (id),
  business_day_id TEXT NOT NULL REFERENCES business_days (id),
  day_no INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('qr', 'waiter', 'counter')),
  type TEXT NOT NULL CHECK (type IN ('dine_in', 'takeaway', 'delivery')),
  status TEXT NOT NULL CHECK (status IN ('pending_approval', 'new', 'preparing', 'ready', 'served', 'rejected', 'cancelled')),
  is_addon INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  device_id TEXT,
  client_order_id TEXT,
  created_at INTEGER NOT NULL,
  accepted_at INTEGER,
  ready_at INTEGER,
  served_at INTEGER,
  updated_at INTEGER NOT NULL,
  cancel_reason TEXT,
  cancelled_by TEXT
);
CREATE INDEX orders_session ON orders (session_id);
CREATE INDEX orders_status ON orders (status);
CREATE INDEX orders_business_day ON orders (business_day_id);
CREATE INDEX orders_updated ON orders (updated_at);
CREATE UNIQUE INDEX orders_day_no ON orders (business_day_id, day_no);
CREATE UNIQUE INDEX orders_client_id ON orders (table_id, client_order_id) WHERE client_order_id IS NOT NULL;

CREATE TABLE order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  name_snapshot TEXT NOT NULL,
  name_ur_snapshot TEXT NOT NULL DEFAULT '',
  variant_snapshot TEXT,
  unit_price INTEGER NOT NULL,
  addons_json TEXT NOT NULL DEFAULT '[]',
  qty INTEGER NOT NULL CHECK (qty >= 1),
  note TEXT NOT NULL DEFAULT '',
  line_total INTEGER NOT NULL,
  cancelled INTEGER NOT NULL DEFAULT 0,
  cancel_reason TEXT,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX order_items_order ON order_items (order_id);

CREATE TABLE bills (
  id TEXT PRIMARY KEY,
  session_id TEXT REFERENCES table_sessions (id),
  bill_no INTEGER NOT NULL UNIQUE,
  subtotal INTEGER NOT NULL,
  discount_type TEXT,
  discount_value INTEGER NOT NULL DEFAULT 0,
  discount_amount INTEGER NOT NULL DEFAULT 0,
  service_charge INTEGER NOT NULL DEFAULT 0,
  tax INTEGER NOT NULL DEFAULT 0,
  rounding INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  printed_count INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  bill_id TEXT NOT NULL REFERENCES bills (id),
  method TEXT NOT NULL,
  amount INTEGER NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  received_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX payments_bill ON payments (bill_id);

CREATE TABLE call_requests (
  id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL REFERENCES tables (id),
  session_id TEXT,
  type TEXT NOT NULL CHECK (type IN ('waiter', 'water', 'bill')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'expired')),
  created_at INTEGER NOT NULL,
  done_by TEXT,
  done_at INTEGER,
  device_id TEXT
);
CREATE INDEX call_requests_status ON call_requests (status, created_at);
CREATE INDEX call_requests_device ON call_requests (device_id, created_at);

CREATE TABLE print_jobs (
  id TEXT PRIMARY KEY,
  printer_id TEXT REFERENCES printers (id),
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  user_id TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  details_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_log_at ON audit_log (at);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'customer' CHECK (kind IN ('staff', 'customer')),
  last_seen INTEGER NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  blocked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
`,
  },
  {
    version: 2,
    name: 'Phase 2: bills, payments, printers, print queue, business days',
    sql: /* sql */ `
ALTER TABLE settings ADD COLUMN slip_lang TEXT NOT NULL DEFAULT 'both' CHECK (slip_lang IN ('en', 'ur', 'both'));

ALTER TABLE printers ADD COLUMN open_drawer INTEGER NOT NULL DEFAULT 0;
ALTER TABLE printers ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE printers ADD COLUMN deleted_at INTEGER;
ALTER TABLE printers ADD COLUMN last_ok_at INTEGER;
ALTER TABLE printers ADD COLUMN last_fail_at INTEGER;
ALTER TABLE printers ADD COLUMN last_error TEXT;

ALTER TABLE print_jobs ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE print_jobs ADD COLUMN next_attempt_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE print_jobs ADD COLUMN ref_type TEXT;
ALTER TABLE print_jobs ADD COLUMN ref_id TEXT;
ALTER TABLE print_jobs ADD COLUMN created_by TEXT;
ALTER TABLE print_jobs ADD COLUMN printed_at INTEGER;
CREATE INDEX print_jobs_queue ON print_jobs (status, printer_id, created_at);
CREATE INDEX print_jobs_created ON print_jobs (created_at);

ALTER TABLE bills ADD COLUMN business_day_id TEXT REFERENCES business_days (id);
ALTER TABLE bills ADD COLUMN table_id TEXT;
ALTER TABLE bills ADD COLUMN order_type TEXT NOT NULL DEFAULT 'dine_in';
ALTER TABLE bills ADD COLUMN lines_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE bills ADD COLUMN order_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE bills ADD COLUMN tax_included INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bills ADD COLUMN gross_total INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bills ADD COLUMN rates_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE bills ADD COLUMN discount_reason TEXT;
ALTER TABLE bills ADD COLUMN discount_by TEXT;
ALTER TABLE bills ADD COLUMN void_reason TEXT;
ALTER TABLE bills ADD COLUMN voided_by TEXT;
ALTER TABLE bills ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX bills_session ON bills (session_id);
CREATE INDEX bills_day ON bills (business_day_id, status);

ALTER TABLE payments ADD COLUMN tendered INTEGER;

ALTER TABLE business_days ADD COLUMN note TEXT NOT NULL DEFAULT '';
`,
  },
  {
    version: 3,
    name: 'Phase 3: setup wizard flag, extra backup folder',
    sql: /* sql */ `
ALTER TABLE settings ADD COLUMN setup_done INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN backup_extra_dir TEXT NOT NULL DEFAULT '';
-- an install that is already in use does not get the first-start wizard
UPDATE settings SET setup_done = 1
 WHERE EXISTS (SELECT 1 FROM orders) OR EXISTS (SELECT 1 FROM tables) OR (SELECT COUNT(*) FROM users) > 1;
`,
  },
  {
    version: 4,
    name: 'Phase 5: takeaway / delivery tickets, transfer / merge, item-level KDS, stations, license',
    sql: /* sql */ `
-- table_sessions.table_id becomes optional (a takeaway / delivery ticket has no table).
-- SQLite cannot drop NOT NULL, so the table is rebuilt; foreign keys are checked at COMMIT.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE table_sessions_v3 AS SELECT * FROM table_sessions;
DROP TABLE table_sessions;
CREATE TABLE table_sessions (
  id TEXT PRIMARY KEY,
  table_id TEXT REFERENCES tables (id),
  opened_at INTEGER NOT NULL,
  closed_at INTEGER,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'bill_printed', 'closed')),
  session_code TEXT NOT NULL,
  guests INTEGER,
  waiter_id TEXT,
  closed_by TEXT,
  kind TEXT NOT NULL DEFAULT 'dine_in' CHECK (kind IN ('dine_in', 'takeaway', 'delivery')),
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  customer_address TEXT NOT NULL DEFAULT '',
  merged_into TEXT
);
INSERT INTO table_sessions (id, table_id, opened_at, closed_at, status, session_code, guests, waiter_id, closed_by)
  SELECT id, table_id, opened_at, closed_at, status, session_code, guests, waiter_id, closed_by FROM table_sessions_v3;
DROP TABLE table_sessions_v3;
CREATE INDEX table_sessions_table ON table_sessions (table_id, closed_at);
CREATE INDEX table_sessions_open ON table_sessions (kind, status);

-- kitchen stations (Grill, Pizza, Drinks) and item-level ready ticks
ALTER TABLE categories ADD COLUMN station TEXT NOT NULL DEFAULT '';
ALTER TABLE order_items ADD COLUMN station TEXT NOT NULL DEFAULT '';
ALTER TABLE order_items ADD COLUMN ready_at INTEGER;
ALTER TABLE order_items ADD COLUMN cancelled_by TEXT;
ALTER TABLE order_items ADD COLUMN cancelled_at INTEGER;

-- who approved / served an order (staff report)
ALTER TABLE orders ADD COLUMN accepted_by TEXT;
ALTER TABLE orders ADD COLUMN served_by TEXT;
CREATE INDEX orders_created ON orders (created_at);
CREATE INDEX audit_log_user ON audit_log (user_id, at);
`,
  },
  {
    version: 5,
    name: 'Phase 6: pilot feedback from staff screens',
    sql: /* sql */ `
CREATE TABLE feedback (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  user_id TEXT,
  user_name TEXT,
  user_role TEXT,
  category TEXT NOT NULL CHECK (category IN ('problem', 'idea', 'question')),
  text TEXT NOT NULL,
  screen TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT ''
);
CREATE INDEX feedback_at ON feedback (at);
`,
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;
