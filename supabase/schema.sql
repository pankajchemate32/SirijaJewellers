-- =====================================================================
-- Jewellery Billing (white-label) — Bullion POS, URD & Inventory
-- Supabase / PostgreSQL schema, multi-tenant (version 2)
--
-- How to install
--   New Supabase project: SQL Editor → paste this whole file → Run.
--   Project that ran the old single-shop schema: first run
--   supabase/migrations/2026-12-06_multitenant_upgrade.sql, then this file.
--   The file is safe to run again (idempotent).
--   Then create the Super Admin once:  npm run setup:superadmin
--   (reads SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPERADMIN_EMAIL and
--   SUPERADMIN_PASSWORD from the environment; no password is stored here).
--
-- Sharing a Supabase project with other apps
-- * Everything this app creates is named jwms_... (tables, functions,
--   indexes, references), so it never touches or reuses another app's
--   tables, including any existing "users" table.
-- * The app's own user list is jwms_users. Logins use the project's
--   Supabase Auth, but only emails listed in jwms_users (or the Super Admin
--   in jwms_platform_admins) can open any of this app's data.
--
-- Design notes
-- * Every business row has tenant_id. Primary keys are (tenant_id, id) and
--   every reference includes tenant_id, so a row can only point at rows of
--   its own tenant.
-- * Reads: row level security shows a signed-in user only the rows of their
--   own tenant, and only the tables their role may open. A request for a
--   table the role may not open is answered 403 (read rule check).
-- * Writes: the browser never writes tables directly. Every save goes
--   through jwms_apply_changeset(), ONE transaction, which takes tenant_id from
--   the signed-in user (whatever the app sent) and checks the role for every
--   table and row. Refusals use SQLSTATE 42501, which the API returns as 403.
-- * Roles: admin (everything), manager (everything except shop settings),
--   purchase (purchases, suppliers, inventory), sales (sales, URD, customers).
-- * The Super Admin (platform owner) is listed in jwms_platform_admins, manages
--   tenants through the jwms_sa_* functions, and cannot see any tenant's data.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Platform tables
-- ---------------------------------------------------------------------

create table if not exists public.jwms_tenants (
  id text primary key,
  code text not null check (code ~ '^[A-Z0-9_-]{2,20}$'),
  name text not null check (btrim(name) <> ''),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists jwms_ux_tenants_code on public.jwms_tenants (upper(code));

-- Super Admins. Filled only by scripts/create-super-admin.mjs (service role).
create table if not exists public.jwms_platform_admins (
  user_id uuid primary key,
  email text not null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 2. Business tables (all scoped by tenant_id)
-- ---------------------------------------------------------------------

create table if not exists public.jwms_users (
  tenant_id text not null,
  id text not null,
  name text not null,
  email text not null,
  role text not null,
  pin text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
-- A login email belongs to exactly one user of one tenant.
create unique index if not exists jwms_ux_users_email on public.jwms_users (lower(email));
-- Username logins (optional; users without an email). The login email of such a user is a hidden
-- address <username>@<domain> made by the app, so a username is unique across all shops like an email.
alter table public.jwms_users add column if not exists username text;
create unique index if not exists jwms_ux_users_username on public.jwms_users (lower(username)) where coalesce(username, '') <> '';
do $$ begin
  alter table public.jwms_users add constraint users_username_format
    check (coalesce(username, '') = '' or username ~ '^[a-z0-9][a-z0-9._-]{2,29}$');
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.jwms_users add constraint users_role_v2 check (role in ('admin', 'manager', 'purchase', 'sales'));
exception when duplicate_object then null; end $$;

create table if not exists public.jwms_shop_settings (
  tenant_id text not null,
  id text not null,
  shop_name text not null,
  address text not null default '',
  phone text not null default '',
  email text not null default '',
  gstin text not null default '',
  state_code text not null default '27',
  invoice_prefix text not null default 'INV-',
  next_invoice_number integer not null default 1001,
  invoice_format text not null default 'A4' check (invoice_format in ('A4', 'THERMAL')),
  default_gst_rate numeric(5,2) not null default 3,
  default_tax_mode text not null default 'CGST_SGST' check (default_tax_mode in ('CGST_SGST', 'IGST')),
  default_gold_making_charge numeric(12,2) not null default 0,
  default_silver_making_charge numeric(12,2) not null default 0,
  enabled_payment_modes text[] not null default array['Cash','Pine Labs Machine','Bank Transfer','URD (Old Gold)'],
  next_stock_seq integer not null default 1001,
  next_purchase_seq integer not null default 1,
  next_return_seq integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
alter table public.jwms_shop_settings add column if not exists next_urd_seq integer not null default 1;
alter table public.jwms_shop_settings add column if not exists logo_data_url text;
do $$ begin
  alter table public.jwms_shop_settings add constraint shop_settings_logo_size
    check (logo_data_url is null or logo_data_url = '' or (left(logo_data_url, 11) = 'data:image/' and length(logo_data_url) <= 200000));
exception when duplicate_object then null; end $$;
create unique index if not exists jwms_ux_shop_settings_tenant on public.jwms_shop_settings (tenant_id);

create table if not exists public.jwms_metal_rates (
  tenant_id text not null,
  id text not null,
  metal text not null check (metal in ('Gold', 'Silver')),
  purity text not null,
  rate_per_gram numeric(12,2) not null check (rate_per_gram > 0),
  effective_at timestamptz not null default now(),
  updated_by text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
create index if not exists jwms_ix_metal_rates_lookup on public.jwms_metal_rates (tenant_id, metal, effective_at desc);

create table if not exists public.jwms_products (
  tenant_id text not null,
  id text not null,
  sku_code text not null,
  name text not null,
  metal text not null check (metal in ('Gold', 'Silver')),
  purity text not null,
  weight_grams numeric(10,3) not null check (weight_grams > 0),
  type text not null check (type in ('Coin', 'Bar')),
  hsn_code text not null default '',
  description text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
create unique index if not exists jwms_ux_products_sku on public.jwms_products (tenant_id, upper(sku_code));

create table if not exists public.jwms_suppliers (
  tenant_id text not null,
  id text not null,
  name text not null,
  contact_number text not null default '',
  address text not null default '',
  gstin text not null default '',
  supplier_type text not null default 'MMTC'
    check (supplier_type in ('MMTC', 'Bullion Wholesaler', 'Refinery', 'Other')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id)
);

create table if not exists public.jwms_customers (
  tenant_id text not null,
  id text not null,
  name text not null,
  mobile text not null default '',
  address text not null default '',
  gstin text not null default '',
  pan text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id),
  constraint customers_gstin_format check (gstin = '' or gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  constraint customers_pan_format check (pan = '' or pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  constraint customers_pan_matches_gstin check (gstin = '' or pan = substr(gstin, 3, 10))
);
create index if not exists jwms_ix_customers_mobile on public.jwms_customers (tenant_id, mobile);

create table if not exists public.jwms_stores (
  tenant_id text not null,
  id text not null,
  code text not null check (btrim(code) <> ''),
  name text not null check (btrim(name) <> ''),
  address text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
create unique index if not exists jwms_ux_stores_code on public.jwms_stores (tenant_id, upper(code));

create table if not exists public.jwms_serial_prefix_rules (
  tenant_id text not null,
  id text not null,
  match_text text not null default '',
  prefix text not null check (btrim(prefix) <> ''),
  digits integer not null default 6 check (digits between 1 and 12),
  priority integer not null default 10,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id)
);

-- Last running number used per prefix. Changed only by reserve_serials().
create table if not exists public.jwms_serial_counters (
  tenant_id text not null,
  prefix text not null,
  last_value bigint not null default 0 check (last_value >= 0),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, prefix)
);

create table if not exists public.jwms_purchases (
  tenant_id text not null,
  id text not null,
  purchase_number text not null,
  supplier_id text not null,
  supplier_invoice_number text not null,
  purchase_date date not null,
  status text not null check (status in ('draft', 'completed', 'reversed')),
  tax_mode text not null check (tax_mode in ('CGST_SGST', 'IGST')),
  subtotal numeric(14,2) not null default 0,
  discount_total numeric(14,2) not null default 0,
  taxable_amount numeric(14,2) not null default 0,
  gst_rate numeric(5,2) not null default 0,
  cgst_amount numeric(14,2) not null default 0,
  sgst_amount numeric(14,2) not null default 0,
  igst_amount numeric(14,2) not null default 0,
  gst_total numeric(14,2) not null default 0,
  grand_total numeric(14,2) not null default 0,
  amount_paid numeric(14,2) not null default 0 check (amount_paid >= 0),
  balance_due numeric(14,2) not null default 0 check (balance_due >= 0),
  payment_mode text not null default 'Bank Transfer',
  payment_status text not null check (payment_status in ('paid', 'partial', 'unpaid')),
  notes text not null default '',
  attachment_name text,
  attachment_data_url text,
  reversal_reason text,
  reversed_at timestamptz,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
create unique index if not exists jwms_ux_purchases_number on public.jwms_purchases (tenant_id, purchase_number);
create index if not exists jwms_ix_purchases_supplier on public.jwms_purchases (tenant_id, supplier_id, purchase_date desc);
create index if not exists jwms_ix_purchases_date on public.jwms_purchases (tenant_id, purchase_date desc);

create table if not exists public.jwms_purchase_items (
  tenant_id text not null,
  id text not null,
  purchase_id text not null,
  product_id text not null,
  quantity integer not null check (quantity > 0),
  weight_grams numeric(10,3) not null,
  rate_per_gram numeric(12,2) not null,
  making_charges numeric(12,2) not null default 0,
  discount numeric(12,2) not null default 0,
  taxable_amount numeric(14,2) not null,
  gst_rate numeric(5,2) not null,
  gst_amount numeric(14,2) not null,
  total_amount numeric(14,2) not null,
  unit_cost numeric(14,2) not null,
  serial_numbers text[] not null default '{}',
  created_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
create index if not exists jwms_ix_purchase_items_purchase on public.jwms_purchase_items (tenant_id, purchase_id);

create table if not exists public.jwms_sales (
  tenant_id text not null,
  id text not null,
  invoice_number text not null,
  sale_date date not null,
  customer_id text,
  customer_name text not null,
  customer_mobile text not null default '',
  customer_gstin text not null default '',
  customer_address text not null default '',
  customer_pan text not null default '',
  is_walk_in boolean not null default false,
  tax_mode text not null check (tax_mode in ('CGST_SGST', 'IGST')),
  subtotal numeric(14,2) not null,
  discount_total numeric(14,2) not null default 0,
  taxable_amount numeric(14,2) not null,
  gst_rate numeric(5,2) not null,
  cgst_amount numeric(14,2) not null default 0,
  sgst_amount numeric(14,2) not null default 0,
  igst_amount numeric(14,2) not null default 0,
  gst_total numeric(14,2) not null default 0,
  grand_total numeric(14,2) not null,
  amount_received numeric(14,2) not null default 0 check (amount_received >= 0),
  balance_due numeric(14,2) not null default 0 check (balance_due >= 0),
  payment_status text not null check (payment_status in ('paid', 'partial', 'unpaid')),
  notes text not null default '',
  gold_rate_snapshot numeric(12,2) not null default 0,
  silver_rate_snapshot numeric(12,2) not null default 0,
  status text not null check (status in ('completed', 'returned', 'partial_return')),
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
create unique index if not exists jwms_ux_sales_invoice_number on public.jwms_sales (tenant_id, invoice_number);
create index if not exists jwms_ix_sales_date on public.jwms_sales (tenant_id, sale_date desc);
create index if not exists jwms_ix_sales_customer on public.jwms_sales (tenant_id, customer_id);

create table if not exists public.jwms_stock_items (
  tenant_id text not null,
  id text not null,
  product_id text not null,
  serial_number text not null,
  barcode text not null default '',
  purchase_id text,
  purchase_date date not null,
  supplier_id text,
  purchase_price numeric(14,2) not null default 0,
  status text not null check (status in ('Available', 'Sold', 'Returned', 'Damaged')),
  sale_id text,
  sale_item_id text,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
alter table public.jwms_stock_items add column if not exists store_id text;
-- One physical certificate / serial number = one stock record per tenant, ever.
create unique index if not exists jwms_ux_stock_serial on public.jwms_stock_items (tenant_id, upper(btrim(serial_number)));
create index if not exists jwms_ix_stock_product_status on public.jwms_stock_items (tenant_id, product_id, status);
create index if not exists jwms_ix_stock_store on public.jwms_stock_items (tenant_id, store_id);
create index if not exists jwms_ix_stock_barcode on public.jwms_stock_items (tenant_id, barcode) where barcode <> '';

create table if not exists public.jwms_sale_items (
  tenant_id text not null,
  id text not null,
  sale_id text not null,
  product_id text not null,
  stock_item_id text not null,
  serial_number text not null,
  product_name text not null,
  sku_code text not null,
  metal text not null,
  purity text not null,
  weight_grams numeric(10,3) not null,
  hsn_code text not null default '',
  rate_per_gram numeric(12,2) not null,
  making_charges numeric(12,2) not null default 0,
  discount numeric(12,2) not null default 0,
  taxable_amount numeric(14,2) not null,
  gst_rate numeric(5,2) not null,
  gst_amount numeric(14,2) not null,
  line_total numeric(14,2) not null,
  purchase_cost_snapshot numeric(14,2) not null default 0,
  returned boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
create index if not exists jwms_ix_sale_items_sale on public.jwms_sale_items (tenant_id, sale_id);
-- A stock item can be on only one active (not returned) bill line: it can never be sold twice.
create unique index if not exists jwms_ux_sale_items_active_stock on public.jwms_sale_items (tenant_id, stock_item_id) where not returned;

create table if not exists public.jwms_returns (
  tenant_id text not null,
  id text not null,
  return_number text not null,
  sale_id text not null,
  invoice_number text not null,
  sale_item_id text not null,
  stock_item_id text not null,
  serial_number text not null,
  product_name text not null,
  customer_id text,
  customer_name text not null,
  return_date date not null,
  reason text not null check (btrim(reason) <> ''),
  resolution text not null check (resolution in ('refund', 'exchange')),
  refund_amount numeric(14,2) not null default 0 check (refund_amount >= 0),
  refund_mode text not null,
  restock_to_available boolean not null,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
create unique index if not exists jwms_ux_returns_number on public.jwms_returns (tenant_id, return_number);
create unique index if not exists jwms_ux_returns_sale_item on public.jwms_returns (tenant_id, sale_item_id);
create index if not exists jwms_ix_returns_date on public.jwms_returns (tenant_id, return_date desc);

-- Every payment line is its own row: a split bill has one row per mode.
create table if not exists public.jwms_payments (
  tenant_id text not null,
  id text not null,
  reference_type text not null check (reference_type in ('sale', 'purchase', 'refund')),
  reference_id text not null,
  party_id text,
  party_name text not null default '',
  payment_date date not null,
  mode text not null,
  amount numeric(14,2) not null check (amount > 0),
  notes text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
alter table public.jwms_payments add column if not exists reference_no text;
create index if not exists jwms_ix_payments_ref on public.jwms_payments (tenant_id, reference_type, reference_id);
create index if not exists jwms_ix_payments_mode on public.jwms_payments (tenant_id, mode, payment_date);

create table if not exists public.jwms_stock_movements (
  tenant_id text not null,
  id text not null,
  stock_item_id text not null,
  product_id text not null,
  serial_number text not null,
  movement_type text not null check (movement_type in
    ('IMPORT','PURCHASE','PURCHASE_REVERSAL','SALE','RETURN_RESTOCK','RETURN_DAMAGED','ADJUSTMENT')),
  reference_type text not null check (reference_type in ('IMPORT','PURCHASE','SALE','RETURN','ADJUSTMENT')),
  reference_id text not null,
  reference_number text not null default '',
  previous_status text,
  new_status text not null,
  notes text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
create index if not exists jwms_ix_movements_stock on public.jwms_stock_movements (tenant_id, stock_item_id, created_at desc);

-- Every move of a stock unit between stores (append-only history).
create table if not exists public.jwms_store_transfers (
  tenant_id text not null,
  id text not null,
  stock_item_id text not null,
  serial_number text not null,
  from_store_id text,
  to_store_id text not null,
  notes text not null default '',
  moved_by text not null default '',
  created_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
create index if not exists jwms_ix_store_transfers_stock on public.jwms_store_transfers (tenant_id, stock_item_id, created_at desc);

-- URD (old gold bought from / exchanged by a customer).
create table if not exists public.jwms_urd_bills (
  tenant_id text not null,
  id text not null,
  urd_number text not null,
  customer_id text not null,
  customer_name text not null,
  customer_mobile text not null default '',
  urd_date date not null,
  notes text not null default '',
  total_amount numeric(14,2) not null check (total_amount > 0),
  status text not null default 'active' check (status in ('active', 'cancelled')),
  cancel_reason text,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id),
  constraint urd_cancel_reason check (status <> 'cancelled' or btrim(coalesce(cancel_reason, '')) <> '')
);
create unique index if not exists jwms_ux_urd_number on public.jwms_urd_bills (tenant_id, urd_number);
create index if not exists jwms_ix_urd_customer on public.jwms_urd_bills (tenant_id, customer_id, urd_date);

create table if not exists public.jwms_urd_bill_items (
  tenant_id text not null,
  id text not null,
  urd_bill_id text not null,
  description text not null check (btrim(description) <> ''),
  gross_weight numeric(10,3) not null check (gross_weight > 0),
  net_weight numeric(10,3) not null check (net_weight > 0),
  purity text not null default '',
  rate_per_gram numeric(12,2) not null default 0 check (rate_per_gram >= 0),
  amount numeric(14,2) not null check (amount > 0),
  created_at timestamptz not null default now(),
  primary key (tenant_id, id),
  constraint urd_net_le_gross check (net_weight <= gross_weight)
);
create index if not exists jwms_ix_urd_items_bill on public.jwms_urd_bill_items (tenant_id, urd_bill_id);

-- How much of a URD bill's value paid a sales bill (append-only).
create table if not exists public.jwms_urd_adjustments (
  tenant_id text not null,
  id text not null,
  urd_bill_id text not null,
  sale_id text not null,
  payment_id text not null,
  customer_id text not null,
  amount numeric(14,2) not null check (amount > 0),
  created_by text not null default '',
  created_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
create index if not exists jwms_ix_urd_adj_bill on public.jwms_urd_adjustments (tenant_id, urd_bill_id);
create index if not exists jwms_ix_urd_adj_sale on public.jwms_urd_adjustments (tenant_id, sale_id);

-- Optional photo per product / per stock unit, loaded on demand.
create table if not exists public.jwms_item_photos (
  tenant_id text not null,
  id text not null,
  owner_type text not null check (owner_type in ('product', 'stock_item')),
  product_id text,
  stock_item_id text,
  data_url text not null,
  mime_type text not null check (mime_type in ('image/webp', 'image/jpeg', 'image/png')),
  width integer not null check (width between 1 and 2048),
  height integer not null check (height between 1 and 2048),
  size_bytes integer not null check (size_bytes > 0),
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id),
  constraint item_photos_owner_check check (
    (owner_type = 'product' and product_id is not null and stock_item_id is null and id = 'product:' || product_id)
    or (owner_type = 'stock_item' and stock_item_id is not null and product_id is null and id = 'stock_item:' || stock_item_id)
  ),
  constraint item_photos_data_url_check check (
    left(data_url, 23) ~ '^data:image/(webp|jpeg|png);base64,' and length(data_url) <= 400000
  )
);

-- History of every change to a sales bill, purchase or URD bill (append-only).
-- changes = [{ "field": "...", "before": ..., "after": ... }, ...]
create table if not exists public.jwms_audit_logs (
  tenant_id text not null,
  id text not null,
  entity_type text not null check (entity_type in ('sale', 'purchase', 'urd')),
  entity_id text not null,
  entity_number text not null default '',
  action text not null check (action in ('create', 'edit', 'delete', 'cancel', 'reverse', 'payment', 'attachment')),
  summary text not null default '',
  changes jsonb not null default '[]',
  user_name text not null default '',
  created_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
create index if not exists jwms_ix_audit_entity on public.jwms_audit_logs (tenant_id, entity_type, entity_id, created_at desc);
create index if not exists jwms_ix_audit_date on public.jwms_audit_logs (tenant_id, created_at desc);

-- One optional photo per sales bill or purchase (for example a card machine slip),
-- loaded on demand like item photos.
create table if not exists public.jwms_invoice_attachments (
  tenant_id text not null,
  id text not null, -- '<owner_type>:<owner_id>'
  owner_type text not null check (owner_type in ('sale', 'purchase')),
  owner_id text not null,
  data_url text not null,
  mime_type text not null check (mime_type in ('image/webp', 'image/jpeg', 'image/png')),
  width integer not null check (width between 1 and 4096),
  height integer not null check (height between 1 and 4096),
  size_bytes integer not null check (size_bytes > 0),
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id),
  constraint invoice_attachments_id_check check (id = owner_type || ':' || owner_id),
  constraint invoice_attachments_data_url_check check (
    left(data_url, 23) ~ '^data:image/(webp|jpeg|png);base64,' and length(data_url) <= 600000
  )
);

-- ---------------------------------------------------------------------
-- 3. References. Every one includes tenant_id, so no row can point at
--    another tenant's row. Added by name so that this file can run again.
-- ---------------------------------------------------------------------

create or replace function pg_temp.add_fk(p_name text, p_table text, p_cols text, p_ref text, p_ref_cols text, p_extra text default '')
returns void language plpgsql as $$
begin
  execute format('alter table public.%I add constraint %I foreign key (%s) references public.%I (%s) %s deferrable initially deferred',
                 'jwms_' || p_table, 'jwms_' || p_name, p_cols, 'jwms_' || p_ref, p_ref_cols, p_extra);
exception when duplicate_object then null;
end $$;

select pg_temp.add_fk('fk_users_tenant', 'users', 'tenant_id', 'tenants', 'id');
select pg_temp.add_fk('fk_shop_settings_tenant', 'shop_settings', 'tenant_id', 'tenants', 'id');
select pg_temp.add_fk('fk_metal_rates_tenant', 'metal_rates', 'tenant_id', 'tenants', 'id');
select pg_temp.add_fk('fk_products_tenant', 'products', 'tenant_id', 'tenants', 'id');
select pg_temp.add_fk('fk_suppliers_tenant', 'suppliers', 'tenant_id', 'tenants', 'id');
select pg_temp.add_fk('fk_customers_tenant', 'customers', 'tenant_id', 'tenants', 'id');
select pg_temp.add_fk('fk_stores_tenant', 'stores', 'tenant_id', 'tenants', 'id');
select pg_temp.add_fk('fk_serial_rules_tenant', 'serial_prefix_rules', 'tenant_id', 'tenants', 'id');
select pg_temp.add_fk('fk_serial_counters_tenant', 'serial_counters', 'tenant_id', 'tenants', 'id');
select pg_temp.add_fk('fk_purchases_supplier', 'purchases', 'tenant_id, supplier_id', 'suppliers', 'tenant_id, id');
select pg_temp.add_fk('fk_purchase_items_purchase', 'purchase_items', 'tenant_id, purchase_id', 'purchases', 'tenant_id, id', 'on delete cascade');
select pg_temp.add_fk('fk_purchase_items_product', 'purchase_items', 'tenant_id, product_id', 'products', 'tenant_id, id');
select pg_temp.add_fk('fk_sales_customer', 'sales', 'tenant_id, customer_id', 'customers', 'tenant_id, id');
select pg_temp.add_fk('fk_stock_product', 'stock_items', 'tenant_id, product_id', 'products', 'tenant_id, id');
select pg_temp.add_fk('fk_stock_purchase', 'stock_items', 'tenant_id, purchase_id', 'purchases', 'tenant_id, id');
select pg_temp.add_fk('fk_stock_supplier', 'stock_items', 'tenant_id, supplier_id', 'suppliers', 'tenant_id, id');
select pg_temp.add_fk('fk_stock_sale', 'stock_items', 'tenant_id, sale_id', 'sales', 'tenant_id, id');
select pg_temp.add_fk('fk_stock_sale_item', 'stock_items', 'tenant_id, sale_item_id', 'sale_items', 'tenant_id, id');
select pg_temp.add_fk('fk_stock_store', 'stock_items', 'tenant_id, store_id', 'stores', 'tenant_id, id');
select pg_temp.add_fk('fk_sale_items_sale', 'sale_items', 'tenant_id, sale_id', 'sales', 'tenant_id, id');
select pg_temp.add_fk('fk_sale_items_product', 'sale_items', 'tenant_id, product_id', 'products', 'tenant_id, id');
select pg_temp.add_fk('fk_sale_items_stock', 'sale_items', 'tenant_id, stock_item_id', 'stock_items', 'tenant_id, id');
select pg_temp.add_fk('fk_returns_sale', 'returns', 'tenant_id, sale_id', 'sales', 'tenant_id, id');
select pg_temp.add_fk('fk_returns_sale_item', 'returns', 'tenant_id, sale_item_id', 'sale_items', 'tenant_id, id');
select pg_temp.add_fk('fk_returns_stock', 'returns', 'tenant_id, stock_item_id', 'stock_items', 'tenant_id, id');
select pg_temp.add_fk('fk_returns_customer', 'returns', 'tenant_id, customer_id', 'customers', 'tenant_id, id');
select pg_temp.add_fk('fk_payments_tenant', 'payments', 'tenant_id', 'tenants', 'id');
select pg_temp.add_fk('fk_movements_stock', 'stock_movements', 'tenant_id, stock_item_id', 'stock_items', 'tenant_id, id');
select pg_temp.add_fk('fk_movements_product', 'stock_movements', 'tenant_id, product_id', 'products', 'tenant_id, id');
select pg_temp.add_fk('fk_transfers_stock', 'store_transfers', 'tenant_id, stock_item_id', 'stock_items', 'tenant_id, id');
select pg_temp.add_fk('fk_transfers_from', 'store_transfers', 'tenant_id, from_store_id', 'stores', 'tenant_id, id');
select pg_temp.add_fk('fk_transfers_to', 'store_transfers', 'tenant_id, to_store_id', 'stores', 'tenant_id, id');
select pg_temp.add_fk('fk_urd_customer', 'urd_bills', 'tenant_id, customer_id', 'customers', 'tenant_id, id');
select pg_temp.add_fk('fk_urd_items_bill', 'urd_bill_items', 'tenant_id, urd_bill_id', 'urd_bills', 'tenant_id, id');
select pg_temp.add_fk('fk_urd_adj_bill', 'urd_adjustments', 'tenant_id, urd_bill_id', 'urd_bills', 'tenant_id, id');
select pg_temp.add_fk('fk_urd_adj_sale', 'urd_adjustments', 'tenant_id, sale_id', 'sales', 'tenant_id, id');
select pg_temp.add_fk('fk_urd_adj_payment', 'urd_adjustments', 'tenant_id, payment_id', 'payments', 'tenant_id, id');
select pg_temp.add_fk('fk_urd_adj_customer', 'urd_adjustments', 'tenant_id, customer_id', 'customers', 'tenant_id, id');
select pg_temp.add_fk('fk_photos_product', 'item_photos', 'tenant_id, product_id', 'products', 'tenant_id, id', 'on delete cascade');
select pg_temp.add_fk('fk_photos_stock', 'item_photos', 'tenant_id, stock_item_id', 'stock_items', 'tenant_id, id', 'on delete cascade');
select pg_temp.add_fk('fk_audit_tenant', 'audit_logs', 'tenant_id', 'tenants', 'id');
select pg_temp.add_fk('fk_invoice_attachments_tenant', 'invoice_attachments', 'tenant_id', 'tenants', 'id');

-- ---------------------------------------------------------------------
-- 4. Who is signed in
-- ---------------------------------------------------------------------

create or replace function public.jwms_app_email() returns text
language sql stable as $$
  select lower(coalesce(auth.jwt() ->> 'email', ''))
$$;

-- True for the platform owner (Super Admin).
create or replace function public.jwms_is_super_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.jwms_platform_admins p
    where p.user_id::text = coalesce(auth.jwt() ->> 'sub', '')
  )
$$;

-- Tenant of the signed-in user, or null (no active user, or tenant inactive).
create or replace function public.jwms_app_tenant() returns text
language sql stable security definer set search_path = public as $$
  select u.tenant_id from public.jwms_users u join public.jwms_tenants t on t.id = u.tenant_id
  where u.active and t.active and lower(u.email) = public.jwms_app_email() and public.jwms_app_email() <> ''
  limit 1
$$;

-- Role of the signed-in user ('admin' / 'manager' / 'purchase' / 'sales'), or null.
create or replace function public.jwms_app_role() returns text
language sql stable security definer set search_path = public as $$
  select u.role from public.jwms_users u join public.jwms_tenants t on t.id = u.tenant_id
  where u.active and t.active and lower(u.email) = public.jwms_app_email() and public.jwms_app_email() <> ''
  limit 1
$$;

create or replace function public.jwms_app_user_name() returns text
language sql stable security definer set search_path = public as $$
  select u.name from public.jwms_users u
  where u.active and lower(u.email) = public.jwms_app_email() and public.jwms_app_email() <> ''
  limit 1
$$;

-- What the app needs to know after sign-in.
create or replace function public.jwms_whoami() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_user public.jwms_users;
  v_tenant public.jwms_tenants;
begin
  if public.jwms_is_super_admin() then
    return jsonb_build_object('super_admin', true);
  end if;
  select * into v_user from public.jwms_users u
   where u.active and lower(u.email) = public.jwms_app_email() and public.jwms_app_email() <> '' limit 1;
  if not found then
    return jsonb_build_object('super_admin', false);
  end if;
  select * into v_tenant from public.jwms_tenants where id = v_user.tenant_id;
  return jsonb_build_object(
    'super_admin', false,
    'tenant_id', v_user.tenant_id,
    'tenant_name', v_tenant.name,
    'tenant_active', coalesce(v_tenant.active, false),
    'user_id', v_user.id,
    'role', v_user.role);
end $$;

-- Which roles may open which tables (same list as src/lib/permissions.ts).
create or replace function public.jwms_table_read_roles(p_table text) returns text[]
language sql immutable as $$
  select case
    when p_table in ('users','shop_settings','metal_rates','products','stock_items','stores','payments','item_photos','invoice_attachments')
      then array['admin','manager','purchase','sales']
    when p_table in ('suppliers','purchases','purchase_items','stock_movements','store_transfers','serial_prefix_rules')
      then array['admin','manager','purchase']
    when p_table in ('customers','sales','sale_items','returns','urd_bills','urd_bill_items','urd_adjustments')
      then array['admin','manager','sales']
    when p_table = 'audit_logs'
      then array['admin']
    else array[]::text[]
  end
$$;

create or replace function public.jwms_can_read(p_table text) returns boolean
language sql stable as $$
  select coalesce(public.jwms_app_role() = any(public.jwms_table_read_roles(p_table)), false)
$$;

create or replace function public.jwms_business_tables() returns text[]
language sql immutable as $$
  select array['users','shop_settings','metal_rates','products','suppliers','customers','stores',
               'serial_prefix_rules','serial_counters','purchases','purchase_items','sales','sale_items',
               'returns','stock_items','payments','stock_movements','store_transfers','urd_bills',
               'urd_bill_items','urd_adjustments','item_photos','audit_logs','invoice_attachments']
$$;

-- A role that asks for a table it may not open gets an error (SQLSTATE 42501,
-- which the Supabase API returns as HTTP 403). Used inside this app's own read
-- rules only, so nothing in the shared project settings is changed.
create or replace function public.jwms_require_read(p_table text) returns boolean
language plpgsql stable as $fn$
begin
  if not public.jwms_can_read(p_table) then
    raise exception using errcode = '42501', message = format('Not allowed: your role cannot open %s.', p_table);
  end if;
  return true;
end $fn$;

-- Earlier versions of this file used a project-wide API hook for the 403 check.
-- It is removed here, and only if it is this app's own hook.
do $fn$
declare v_current text;
begin
  select split_part(cfg, '=', 2) into v_current
    from pg_db_role_setting s join pg_roles r on r.oid = s.setrole, unnest(s.setconfig) cfg
   where r.rolname = 'authenticator' and cfg like 'pgrst.db_pre_request=%'
   limit 1;
  if v_current = 'public.jwms_check_request' then
    execute 'alter role authenticator reset pgrst.db_pre_request';
    perform pg_notify('pgrst', 'reload config');
  end if;
exception when others then
  raise notice '%', sqlerrm;
end $fn$;
drop function if exists public.jwms_check_request();

-- ---------------------------------------------------------------------
-- 5. Business-rule triggers (they protect the data even if the app has a bug)
-- ---------------------------------------------------------------------

create or replace function public.jwms_resetting() returns boolean
language sql stable as $$ select coalesce(current_setting('jwms.allow_reset', true), '') = 'on' $$;

-- Admin bill edit in progress (set only by apply_changeset, for one bill, inside
-- its transaction): true when the row belongs to that bill.
create or replace function public.jwms_editing(p_kind text, p_id text) returns boolean
language sql stable as $$
  select p_id is not null and coalesce(current_setting('jwms.admin_edit', true), '') = p_kind || ':' || p_id
$$;

-- Append-only tables: history is never edited or deleted (except the rows of
-- the one bill an Admin is editing).
create or replace function public.jwms_trg_append_only() returns trigger
language plpgsql as $$
declare
  v_purchase text;
  v_old jsonb := to_jsonb(old);
begin
  if public.jwms_resetting() then return coalesce(new, old); end if;
  if tg_table_name = 'jwms_payments' and v_old ->> 'reference_type' in ('sale', 'purchase')
     and public.jwms_editing(v_old ->> 'reference_type', v_old ->> 'reference_id') then
    return coalesce(new, old);
  end if;
  if tg_table_name = 'jwms_urd_adjustments' and public.jwms_editing('sale', v_old ->> 'sale_id') then
    return coalesce(new, old);
  end if;
  if tg_table_name in ('jwms_stock_movements', 'jwms_store_transfers') and tg_op = 'DELETE' then
    select purchase_id into v_purchase from public.jwms_stock_items
     where tenant_id = old.tenant_id and id = v_old ->> 'stock_item_id';
    if public.jwms_editing('purchase', v_purchase) then return old; end if;
  end if;
  raise exception 'Records in % are history and cannot be changed or deleted.', tg_table_name;
end $$;
drop trigger if exists movements_readonly on public.jwms_stock_movements;
create trigger movements_readonly before update or delete on public.jwms_stock_movements
  for each row execute function public.jwms_trg_append_only();
drop trigger if exists store_transfers_readonly on public.jwms_store_transfers;
create trigger store_transfers_readonly before update or delete on public.jwms_store_transfers
  for each row execute function public.jwms_trg_append_only();
drop trigger if exists urd_adjustments_readonly on public.jwms_urd_adjustments;
create trigger urd_adjustments_readonly before update or delete on public.jwms_urd_adjustments
  for each row execute function public.jwms_trg_append_only();
drop trigger if exists urd_items_readonly on public.jwms_urd_bill_items;
create trigger urd_items_readonly before update or delete on public.jwms_urd_bill_items
  for each row execute function public.jwms_trg_append_only();
drop trigger if exists payments_readonly on public.jwms_payments;
create trigger payments_readonly before update or delete on public.jwms_payments
  for each row execute function public.jwms_trg_append_only();
drop trigger if exists audit_logs_readonly on public.jwms_audit_logs;
create trigger audit_logs_readonly before update or delete on public.jwms_audit_logs
  for each row execute function public.jwms_trg_append_only();

-- Stock status changes must follow a real transaction.
create or replace function public.jwms_trg_stock_status_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.status = 'Sold' and not exists (
      select 1 from public.jwms_sale_items si
      where si.tenant_id = new.tenant_id and si.id = new.sale_item_id and si.stock_item_id = new.id and not si.returned) then
      raise exception 'Stock % cannot be created as Sold without its bill.', new.serial_number;
    end if;
    return new;
  end if;

  if new.product_id <> old.product_id
     or upper(btrim(new.serial_number)) <> upper(btrim(old.serial_number)) then
    raise exception 'Product and serial number of stock % cannot be changed.', old.serial_number;
  end if;

  if new.status = 'Sold' then
    if old.status = 'Sold' and new.sale_item_id is distinct from old.sale_item_id
       and not (public.jwms_editing('sale', old.sale_id) and new.sale_id = old.sale_id) then
      raise exception 'Serial % is already sold and cannot be sold again.', old.serial_number;
    end if;
    if old.status not in ('Available', 'Sold') then
      raise exception 'Serial % is % and cannot be sold.', old.serial_number, old.status;
    end if;
    if not exists (
      select 1 from public.jwms_sale_items si
      where si.tenant_id = new.tenant_id and si.id = new.sale_item_id and si.stock_item_id = new.id and not si.returned) then
      raise exception 'Serial % can only be marked Sold through a bill.', old.serial_number;
    end if;
  elsif old.status = 'Sold' then
    if public.jwms_editing('sale', old.sale_id) and new.status = 'Available' then
      -- Admin removed this coin from the bill it was sold on.
      return new;
    end if;
    if not exists (
      select 1 from public.jwms_returns r
      where r.tenant_id = old.tenant_id and r.stock_item_id = old.id and r.sale_item_id = old.sale_item_id) then
      raise exception 'Serial % can only come back to stock through a sales return.', old.serial_number;
    end if;
  end if;

  if old.store_id is not null and new.store_id is distinct from old.store_id and old.status = 'Sold' and new.status = 'Sold' then
    raise exception 'Sold stock % cannot be moved between stores.', old.serial_number;
  end if;
  return new;
end $$;
drop trigger if exists stock_status_guard on public.jwms_stock_items;
create trigger stock_status_guard before insert or update on public.jwms_stock_items
  for each row execute function public.jwms_trg_stock_status_guard();

-- Completed bills keep their prices, tax and totals forever.
create or replace function public.jwms_trg_sales_guard() returns trigger
language plpgsql as $$
begin
  if public.jwms_editing('sale', old.id) then
    -- Admin edit: everything may change except the bill number.
    if new.invoice_number <> old.invoice_number then
      raise exception 'The number of invoice % cannot be changed.', old.invoice_number;
    end if;
    return new;
  end if;
  if new.invoice_number <> old.invoice_number
     or new.sale_date <> old.sale_date
     or new.subtotal <> old.subtotal
     or new.discount_total <> old.discount_total
     or new.taxable_amount <> old.taxable_amount
     or new.gst_total <> old.gst_total
     or new.grand_total <> old.grand_total
     or new.gold_rate_snapshot <> old.gold_rate_snapshot
     or new.silver_rate_snapshot <> old.silver_rate_snapshot then
    raise exception 'Invoice % is final; its prices and totals cannot be changed.', old.invoice_number;
  end if;
  if new.amount_received < old.amount_received then
    raise exception 'Received amount on invoice % cannot be reduced.', old.invoice_number;
  end if;
  return new;
end $$;
drop trigger if exists sales_guard on public.jwms_sales;
create trigger sales_guard before update on public.jwms_sales
  for each row execute function public.jwms_trg_sales_guard();

create or replace function public.jwms_trg_sale_items_guard() returns trigger
language plpgsql as $$
begin
  if public.jwms_editing('sale', old.sale_id) and not old.returned and not new.returned then
    return new;
  end if;
  if (to_jsonb(new) - 'returned') <> (to_jsonb(old) - 'returned') then
    raise exception 'Bill lines cannot be changed after saving.';
  end if;
  if old.returned and not new.returned then
    raise exception 'A returned bill line cannot be un-returned.';
  end if;
  return new;
end $$;
drop trigger if exists sale_items_guard on public.jwms_sale_items;
create trigger sale_items_guard before update on public.jwms_sale_items
  for each row execute function public.jwms_trg_sale_items_guard();

-- Completed purchases change only through payment or a controlled reversal.
create or replace function public.jwms_trg_purchases_guard() returns trigger
language plpgsql as $$
begin
  if public.jwms_editing('purchase', old.id) and old.status = 'completed' and new.status = 'completed'
     and new.purchase_number = old.purchase_number then
    return new; -- Admin edit of a completed purchase
  end if;
  if old.status = 'reversed' then
    raise exception 'Purchase % is reversed and cannot be changed.', old.purchase_number;
  end if;
  if old.status = 'completed' then
    if new.status not in ('completed', 'reversed')
       or new.grand_total <> old.grand_total
       or new.taxable_amount <> old.taxable_amount
       or new.supplier_id <> old.supplier_id
       or new.purchase_date <> old.purchase_date then
      raise exception 'Completed purchase % cannot be edited. Use reversal instead.', old.purchase_number;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists purchases_guard on public.jwms_purchases;
create trigger purchases_guard before update on public.jwms_purchases
  for each row execute function public.jwms_trg_purchases_guard();

create or replace function public.jwms_trg_purchase_items_guard() returns trigger
language plpgsql as $$
declare v_status text;
begin
  if public.jwms_resetting() or public.jwms_editing('purchase', coalesce(new.purchase_id, old.purchase_id)) then
    return coalesce(new, old);
  end if;
  select status into v_status from public.jwms_purchases
   where tenant_id = coalesce(new.tenant_id, old.tenant_id) and id = coalesce(new.purchase_id, old.purchase_id);
  if tg_op <> 'INSERT' and v_status is distinct from 'draft' and v_status is not null then
    raise exception 'Lines of a completed purchase cannot be changed.';
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists purchase_items_guard on public.jwms_purchase_items;
create trigger purchase_items_guard before update or delete on public.jwms_purchase_items
  for each row execute function public.jwms_trg_purchase_items_guard();

-- URD bills: value and customer are final; cancel only while unused.
create or replace function public.jwms_trg_urd_bills_guard() returns trigger
language plpgsql as $$
begin
  if new.urd_number <> old.urd_number or new.customer_id <> old.customer_id
     or new.total_amount <> old.total_amount or new.urd_date <> old.urd_date then
    raise exception 'URD bill % is final; its customer, date and value cannot be changed.', old.urd_number;
  end if;
  if old.status = 'cancelled' and new.status <> 'cancelled' then
    raise exception 'A cancelled URD bill cannot be re-opened.';
  end if;
  if new.status = 'cancelled' and old.status <> 'cancelled' and exists (
     select 1 from public.jwms_urd_adjustments a where a.tenant_id = old.tenant_id and a.urd_bill_id = old.id) then
    raise exception 'URD bill % is already used on a sales bill and cannot be cancelled.', old.urd_number;
  end if;
  return new;
end $$;
drop trigger if exists urd_bills_guard on public.jwms_urd_bills;
create trigger urd_bills_guard before update on public.jwms_urd_bills
  for each row execute function public.jwms_trg_urd_bills_guard();

-- A URD adjustment can never use more than what is left on the URD bill.
create or replace function public.jwms_trg_urd_adjustment_check() returns trigger
language plpgsql as $$
declare
  v_bill public.jwms_urd_bills;
  v_used numeric;
begin
  -- Lock the URD bill so two counters cannot use the same balance at once.
  select * into v_bill from public.jwms_urd_bills
   where tenant_id = new.tenant_id and id = new.urd_bill_id for update;
  if not found then
    raise exception 'URD bill not found.';
  end if;
  if v_bill.status <> 'active' then
    raise exception 'URD bill % is cancelled and cannot be used.', v_bill.urd_number;
  end if;
  if v_bill.customer_id <> new.customer_id then
    raise exception 'URD bill % belongs to another customer.', v_bill.urd_number;
  end if;
  select coalesce(sum(amount), 0) into v_used from public.jwms_urd_adjustments
   where tenant_id = new.tenant_id and urd_bill_id = new.urd_bill_id;
  if v_used + new.amount > v_bill.total_amount + 0.004 then
    raise exception 'URD adjustment exceeds balance: URD bill % has only % left.',
      v_bill.urd_number, v_bill.total_amount - v_used using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists urd_adjustment_check on public.jwms_urd_adjustments;
create trigger urd_adjustment_check before insert on public.jwms_urd_adjustments
  for each row execute function public.jwms_trg_urd_adjustment_check();

-- A URD payment line must be fully backed by URD adjustments (checked at commit).
create or replace function public.jwms_trg_urd_payment_backed() returns trigger
language plpgsql as $$
declare v_backed numeric;
begin
  if new.mode <> 'URD (Old Gold)' then return null; end if;
  if new.reference_type <> 'sale' then
    raise exception 'URD (Old Gold) can only pay a sales bill.';
  end if;
  select coalesce(sum(amount), 0) into v_backed from public.jwms_urd_adjustments
   where tenant_id = new.tenant_id and payment_id = new.id;
  if abs(v_backed - new.amount) > 0.004 then
    raise exception 'URD payment of % must match the URD bills used (%).', new.amount, v_backed;
  end if;
  return null;
end $$;
drop trigger if exists urd_payment_backed on public.jwms_payments;
create constraint trigger urd_payment_backed after insert on public.jwms_payments
  deferrable initially deferred
  for each row execute function public.jwms_trg_urd_payment_backed();

-- ---------------------------------------------------------------------
-- 6. apply_changeset: the only way the app writes data (one transaction)
--
--   p_changes = {
--     "upserts": { "<table>": [ {row}, ... ], ... },
--     "deletes": { "<table>": [ "id", ... ], ... }
--   }
-- ---------------------------------------------------------------------

create or replace function public.jwms_deny(p_message text) returns void
language plpgsql as $$
begin
  raise exception using errcode = '42501', message = 'Not allowed: ' || p_message;
end $$;

create or replace function public.jwms_apply_changeset(p_changes jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant text := public.jwms_app_tenant();
  v_role text := public.jwms_app_role();
  -- Upsert order respects references.
  v_tables text[] := array[
    'users','shop_settings','metal_rates','stores','serial_prefix_rules','products','suppliers','customers',
    'purchases','purchase_items','sales','sale_items','returns','stock_items',
    'payments','stock_movements','store_transfers','urd_bills','urd_bill_items','urd_adjustments','audit_logs'];
  v_write jsonb := '{
    "users": ["admin","manager"],
    "shop_settings": ["admin","manager","purchase","sales"],
    "metal_rates": ["admin","manager"],
    "stores": ["admin","manager"],
    "serial_prefix_rules": ["admin"],
    "products": ["admin","manager","purchase","sales"],
    "suppliers": ["admin","manager","purchase"],
    "customers": ["admin","manager","sales"],
    "purchases": ["admin","manager","purchase"],
    "purchase_items": ["admin","manager","purchase"],
    "sales": ["admin","manager","sales"],
    "sale_items": ["admin","manager","sales"],
    "returns": ["admin","manager","sales"],
    "stock_items": ["admin","manager","purchase","sales"],
    "payments": ["admin","manager","purchase","sales"],
    "stock_movements": ["admin","manager","purchase","sales"],
    "store_transfers": ["admin","manager","purchase"],
    "urd_bills": ["admin","manager","sales"],
    "urd_bill_items": ["admin","manager","sales"],
    "urd_adjustments": ["admin","manager","sales"],
    "audit_logs": ["admin","manager","purchase","sales"]
  }';
  v_counters text[] := array['next_invoice_number','next_stock_seq','next_purchase_seq','next_return_seq','next_urd_seq'];
  v_table text;
  v_rows jsonb;
  v_cols text;
  v_set text;
  v_id text;
  v_status text;
  v_count int := 0;
  v_row jsonb;
  v_old jsonb;
  v_ok boolean;
  -- Admin bill edit: { "edit": { "kind": "sale" | "purchase", "id": "<bill id>" } }
  v_edit_kind text := p_changes #>> '{edit,kind}';
  v_edit_id text := p_changes #>> '{edit,id}';
  v_delete_order text[] := array[
    'purchases','purchase_items','urd_adjustments','payments','sale_items',
    'stock_movements','store_transfers','stock_items'];
begin
  if v_tenant is null or v_role is null then
    perform public.jwms_deny('your login is not an active user of an active shop. Ask your Admin to add your email.');
  end if;

  -- Admin bill edit: only an Admin, one existing bill, and the bill guards then let
  -- this one bill (and nothing else) change for the rest of this transaction.
  if p_changes ? 'edit' then
    if v_role <> 'admin' then
      perform public.jwms_deny('only an Admin can edit bills.');
    end if;
    if v_edit_kind = 'sale' then
      select status into v_status from public.jwms_sales where tenant_id = v_tenant and id = v_edit_id;
      if v_status is null then
        raise exception 'The invoice to edit was not found.';
      end if;
      if v_status <> 'completed' or exists (
         select 1 from public.jwms_returns r where r.tenant_id = v_tenant and r.sale_id = v_edit_id) then
        raise exception 'An invoice with returned items cannot be edited.';
      end if;
    elsif v_edit_kind = 'purchase' then
      select status into v_status from public.jwms_purchases where tenant_id = v_tenant and id = v_edit_id;
      if v_status is distinct from 'completed' then
        raise exception 'Only a completed purchase can be edited this way.';
      end if;
    else
      raise exception 'Unknown bill to edit.';
    end if;
    perform set_config('jwms.admin_edit', v_edit_kind || ':' || v_edit_id, true);
  end if;

  for v_table in select jsonb_object_keys(coalesce(p_changes -> 'upserts', '{}')) loop
    if not (v_table = any(v_tables)) then
      perform public.jwms_deny(format('the app cannot write %s.', v_table));
    end if;
    if jsonb_array_length(p_changes -> 'upserts' -> v_table) > 0
       and not (v_write -> v_table ? v_role) then
      perform public.jwms_deny(format('your role (%s) cannot change %s.', v_role, v_table));
    end if;
  end loop;

  -- Row checks that depend on what is being changed.
  for v_row in select * from jsonb_array_elements(coalesce(p_changes #> '{upserts,users}', '[]')) loop
    select to_jsonb(u) into v_old from public.jwms_users u where u.tenant_id = v_tenant and u.id = v_row ->> 'id';
    if v_role <> 'admin' and (v_row ->> 'role' = 'admin' or v_old ->> 'role' = 'admin') then
      perform public.jwms_deny('only an Admin can add or change Admin users.');
    end if;
    -- A login (username or email) belongs to one user of one shop: say so plainly instead of a key error.
    if exists (select 1 from public.jwms_users u
                where (lower(u.email) = lower(v_row ->> 'email')
                       or (coalesce(v_row ->> 'username', '') <> '' and lower(u.username) = lower(v_row ->> 'username')))
                  and not (u.tenant_id = v_tenant and u.id = v_row ->> 'id'))
       or exists (select 1 from public.jwms_platform_admins p where lower(p.email) = lower(v_row ->> 'email')) then
      raise exception 'This % is already used by another login.',
        case when coalesce(v_row ->> 'username', '') <> '' then 'username' else 'email' end
        using errcode = '23505';
    end if;
  end loop;

  for v_row in select * from jsonb_array_elements(coalesce(p_changes #> '{upserts,shop_settings}', '[]')) loop
    select to_jsonb(s) into v_old from public.jwms_shop_settings s where s.tenant_id = v_tenant and s.id = v_row ->> 'id';
    if v_role <> 'admin' then
      if v_old is null then
        perform public.jwms_deny('only an Admin can change shop settings.');
      end if;
      -- Other roles may only move the bill / stock / URD counters forward.
      -- (compared as typed values, so 3 and 3.00 or two spellings of a time are equal)
      if ((v_old - v_counters - 'updated_at')
          <> (to_jsonb(jsonb_populate_record(null::public.jwms_shop_settings, v_old || (v_row - 'tenant_id'))) - v_counters - 'updated_at')) then
        perform public.jwms_deny('only an Admin can change shop settings.');
      end if;
    end if;
  end loop;

  if v_role = 'sales' then
    for v_row in select * from jsonb_array_elements(coalesce(p_changes #> '{upserts,stock_items}', '[]')) loop
      -- A new unit is allowed only as a quick add from the sales bill (with its QUICK-ADD import movement).
      if not exists (select 1 from public.jwms_stock_items s where s.tenant_id = v_tenant and s.id = v_row ->> 'id')
         and ((v_row ->> 'status') is distinct from 'Available'
              or not exists (
                select 1 from jsonb_array_elements(coalesce(p_changes #> '{upserts,stock_movements}', '[]')) m
                where m ->> 'stock_item_id' = v_row ->> 'id'
                  and m ->> 'movement_type' = 'IMPORT' and m ->> 'reference_number' = 'QUICK-ADD')) then
        perform public.jwms_deny('Sales users cannot add stock.');
      end if;
    end loop;
  end if;

  for v_row in select * from jsonb_array_elements(coalesce(p_changes #> '{upserts,payments}', '[]')) loop
    if v_row ->> 'reference_type' = 'purchase' and v_role = 'sales' then
      perform public.jwms_deny('Sales users cannot record supplier payments.');
    end if;
    if v_row ->> 'reference_type' in ('sale', 'refund') and v_role = 'purchase' then
      perform public.jwms_deny('Purchase users cannot record customer payments.');
    end if;
  end loop;

  for v_row in select * from jsonb_array_elements(coalesce(p_changes #> '{upserts,stock_movements}', '[]')) loop
    if v_row ->> 'movement_type' in ('ADJUSTMENT', 'PURCHASE_REVERSAL') and v_role not in ('admin', 'manager') then
      perform public.jwms_deny('only an Admin or Manager can adjust stock or reverse purchases.');
    end if;
    if v_role = 'purchase' and v_row ->> 'movement_type' not in ('IMPORT', 'PURCHASE') then
      perform public.jwms_deny('Purchase users cannot record sales or returns.');
    end if;
    -- Sales users may add a missing item from the sales bill (an IMPORT marked QUICK-ADD).
    if v_role = 'sales' and v_row ->> 'movement_type' not in ('SALE', 'RETURN_RESTOCK', 'RETURN_DAMAGED')
       and not (v_row ->> 'movement_type' = 'IMPORT' and v_row ->> 'reference_number' = 'QUICK-ADD') then
      perform public.jwms_deny('Sales users cannot record purchases or stock imports.');
    end if;
  end loop;

  -- Sales users may add new products (from the sales bill) but not change existing ones.
  if v_role = 'sales' then
    for v_row in select * from jsonb_array_elements(coalesce(p_changes #> '{upserts,products}', '[]')) loop
      if exists (select 1 from public.jwms_products where tenant_id = v_tenant and id = v_row ->> 'id') then
        perform public.jwms_deny('Sales users can add new products but not change existing ones.');
      end if;
    end loop;
  end if;

  if v_role not in ('admin', 'manager') then
    for v_row in select * from jsonb_array_elements(coalesce(p_changes #> '{upserts,urd_bills}', '[]')) loop
      if v_row ->> 'status' = 'cancelled' then
        perform public.jwms_deny('only an Admin or Manager can cancel a URD bill.');
      end if;
    end loop;
  end if;

  -- Deletes. Normally only draft purchases (and their lines). In an Admin bill
  -- edit, also the lines, payments, URD use and (purchase) unsold stock of that bill.
  for v_table in select jsonb_object_keys(coalesce(p_changes -> 'deletes', '{}')) loop
    if jsonb_array_length(p_changes -> 'deletes' -> v_table) > 0 and not (v_table = any(v_delete_order)) then
      raise exception 'Records in % cannot be deleted.', v_table;
    end if;
  end loop;
  foreach v_table in array v_delete_order loop
    if jsonb_array_length(coalesce(p_changes -> 'deletes' -> v_table, '[]')) = 0 then
      continue;
    end if;
    if v_table in ('purchases', 'purchase_items') then
      if v_role not in ('admin', 'manager', 'purchase') then
        perform public.jwms_deny(format('your role (%s) cannot change %s.', v_role, v_table));
      end if;
    elsif v_edit_kind is null then
      raise exception 'Records in % cannot be deleted.', v_table;
    end if;
    for v_id in select jsonb_array_elements_text(p_changes -> 'deletes' -> v_table) loop
      if v_table = 'purchases' then
        select status into v_status from public.jwms_purchases where tenant_id = v_tenant and id = v_id;
        if v_status is distinct from 'draft' and v_status is not null then
          raise exception 'Only draft purchases can be deleted.';
        end if;
      elsif v_table <> 'purchase_items' then
        v_ok := case v_table
          when 'sale_items' then v_edit_kind = 'sale' and exists (
            select 1 from public.jwms_sale_items x where x.tenant_id = v_tenant and x.id = v_id and x.sale_id = v_edit_id and not x.returned)
          when 'payments' then exists (
            select 1 from public.jwms_payments x where x.tenant_id = v_tenant and x.id = v_id
              and x.reference_type = v_edit_kind and x.reference_id = v_edit_id)
          when 'urd_adjustments' then v_edit_kind = 'sale' and exists (
            select 1 from public.jwms_urd_adjustments x where x.tenant_id = v_tenant and x.id = v_id and x.sale_id = v_edit_id)
          when 'stock_movements' then v_edit_kind = 'purchase' and exists (
            select 1 from public.jwms_stock_movements x join public.jwms_stock_items s
              on s.tenant_id = x.tenant_id and s.id = x.stock_item_id
             where x.tenant_id = v_tenant and x.id = v_id and s.purchase_id = v_edit_id)
          when 'store_transfers' then v_edit_kind = 'purchase' and exists (
            select 1 from public.jwms_store_transfers x join public.jwms_stock_items s
              on s.tenant_id = x.tenant_id and s.id = x.stock_item_id
             where x.tenant_id = v_tenant and x.id = v_id and s.purchase_id = v_edit_id)
          when 'stock_items' then v_edit_kind = 'purchase' and exists (
            select 1 from public.jwms_stock_items s where s.tenant_id = v_tenant and s.id = v_id
              and s.purchase_id = v_edit_id and s.status = 'Available'
              and not exists (select 1 from public.jwms_sale_items si where si.tenant_id = v_tenant and si.stock_item_id = s.id))
          else false
        end;
        if not coalesce(v_ok, false) then
          raise exception 'Only lines of the bill being edited (and its unsold stock) can be removed.';
        end if;
      end if;
      execute format('delete from public.%I where tenant_id = $1 and id = $2', 'jwms_' || v_table) using v_tenant, v_id;
    end loop;
  end loop;

  -- Upserts. tenant_id always comes from the signed-in user, never from the app.
  foreach v_table in array v_tables loop
    v_rows := p_changes -> 'upserts' -> v_table;
    if v_rows is null or jsonb_array_length(v_rows) = 0 then
      continue;
    end if;
    select jsonb_agg(r || jsonb_build_object('tenant_id', v_tenant)) into v_rows
      from jsonb_array_elements(v_rows) r;
    if v_table = 'audit_logs' then
      -- Who and when always come from the database, never from the app.
      select jsonb_agg(r || jsonb_build_object('user_name', coalesce(public.jwms_app_user_name(), ''), 'created_at', now())) into v_rows
        from jsonb_array_elements(v_rows) r;
    end if;

    select string_agg(quote_ident(column_name), ', ' order by ordinal_position),
           string_agg(
             case
               when v_table = 'shop_settings' and column_name = any(v_counters)
                 -- counters never go backwards (two counters saving at once)
                 then format('%1$I = greatest(t.%1$I, excluded.%1$I)', column_name)
               else format('%1$I = excluded.%1$I', column_name)
             end, ', ' order by ordinal_position)
             filter (where column_name not in ('id', 'tenant_id'))
      into v_cols, v_set
      from information_schema.columns
     where table_schema = 'public' and table_name = 'jwms_' || v_table;

    execute format(
      'insert into public.%1$I as t (%2$s) select %2$s from jsonb_populate_recordset(null::public.%1$I, $1) '
      || 'on conflict (tenant_id, id) do update set %3$s',
      'jwms_' || v_table, v_cols, v_set) using v_rows;
    v_count := v_count + jsonb_array_length(v_rows);
  end loop;

  perform set_config('jwms.admin_edit', '', true);
  return jsonb_build_object('ok', true, 'rows', v_count);
end $$;

-- ---------------------------------------------------------------------
-- 7. Purchase serial numbers (atomic, per tenant)
-- ---------------------------------------------------------------------

-- Hands out the next p_count serials for a supplier, using the first
-- matching rule (supplier name contains match_text, any case; a blank
-- match_text is the default rule). Returns [] when no rule applies.
-- The counter row is locked, so two counters never get the same number.
create or replace function public.jwms_reserve_serials(p_supplier_id text, p_count integer) returns text[]
language plpgsql security definer set search_path = public as $$
declare
  v_tenant text := public.jwms_app_tenant();
  v_role text := public.jwms_app_role();
  v_name text;
  v_rule public.jwms_serial_prefix_rules;
  v_last bigint;
  v_out text[] := '{}';
  i integer;
begin
  if v_tenant is null or v_role not in ('admin', 'manager', 'purchase') then
    perform public.jwms_deny('your role cannot create purchase bills.');
  end if;
  if p_count is null or p_count < 1 or p_count > 10000 then
    raise exception 'Ask for 1 to 10000 serial numbers.';
  end if;
  select upper(name) into v_name from public.jwms_suppliers where tenant_id = v_tenant and id = p_supplier_id;
  if v_name is null then
    raise exception 'Supplier not found.';
  end if;

  select * into v_rule from public.jwms_serial_prefix_rules r
   where r.tenant_id = v_tenant and r.active and btrim(r.prefix) <> ''
     and btrim(r.match_text) <> '' and position(upper(btrim(r.match_text)) in v_name) > 0
   order by r.priority, length(btrim(r.match_text)) desc
   limit 1;
  if not found then
    select * into v_rule from public.jwms_serial_prefix_rules r
     where r.tenant_id = v_tenant and r.active and btrim(r.prefix) <> '' and btrim(r.match_text) = ''
     order by r.priority limit 1;
  end if;
  if not found then
    return v_out;
  end if;

  -- First use of a prefix: start after the highest number already in stock.
  insert into public.jwms_serial_counters (tenant_id, prefix, last_value)
  select v_tenant, v_rule.prefix, coalesce(max(substr(upper(btrim(s.serial_number)), length(v_rule.prefix) + 1)::bigint), 0)
    from public.jwms_stock_items s
   where s.tenant_id = v_tenant
     and upper(btrim(s.serial_number)) like upper(v_rule.prefix) || '%'
     and substr(upper(btrim(s.serial_number)), length(v_rule.prefix) + 1) ~ '^[0-9]{1,18}$'
  on conflict (tenant_id, prefix) do nothing;

  update public.jwms_serial_counters
     set last_value = last_value + p_count, updated_at = now()
   where tenant_id = v_tenant and prefix = v_rule.prefix
  returning last_value - p_count into v_last;

  for i in 1 .. p_count loop
    v_out := v_out || (v_rule.prefix || lpad((v_last + i)::text, greatest(v_rule.digits, length((v_last + i)::text)), '0'));
  end loop;
  return v_out;
end $$;

-- ---------------------------------------------------------------------
-- 8. Tenant data reset (Admin) and Super Admin tenant management
-- ---------------------------------------------------------------------

-- Admin only: wipe this tenant's business data (users are kept). Used by
-- Settings → "Load sample data" / "Restore backup" before saving the new data.
create or replace function public.jwms_reset_business_data() returns void
language plpgsql security definer set search_path = public as $$
declare v_tenant text := public.jwms_app_tenant();
begin
  if v_tenant is null or public.jwms_app_role() is distinct from 'admin' then
    perform public.jwms_deny('only an Admin can reset data.');
  end if;
  perform set_config('jwms.allow_reset', 'on', true);
  delete from public.jwms_item_photos where tenant_id = v_tenant;
  delete from public.jwms_invoice_attachments where tenant_id = v_tenant;
  delete from public.jwms_audit_logs where tenant_id = v_tenant;
  delete from public.jwms_urd_adjustments where tenant_id = v_tenant;
  delete from public.jwms_urd_bill_items where tenant_id = v_tenant;
  delete from public.jwms_urd_bills where tenant_id = v_tenant;
  delete from public.jwms_store_transfers where tenant_id = v_tenant;
  delete from public.jwms_stock_movements where tenant_id = v_tenant;
  delete from public.jwms_payments where tenant_id = v_tenant;
  delete from public.jwms_returns where tenant_id = v_tenant;
  delete from public.jwms_sale_items where tenant_id = v_tenant;
  delete from public.jwms_stock_items where tenant_id = v_tenant;
  delete from public.jwms_sales where tenant_id = v_tenant;
  delete from public.jwms_purchase_items where tenant_id = v_tenant;
  delete from public.jwms_purchases where tenant_id = v_tenant;
  delete from public.jwms_customers where tenant_id = v_tenant;
  delete from public.jwms_suppliers where tenant_id = v_tenant;
  delete from public.jwms_products where tenant_id = v_tenant;
  delete from public.jwms_metal_rates where tenant_id = v_tenant;
  delete from public.jwms_stores where tenant_id = v_tenant;
  delete from public.jwms_serial_prefix_rules where tenant_id = v_tenant;
  delete from public.jwms_serial_counters where tenant_id = v_tenant;
  delete from public.jwms_shop_settings where tenant_id = v_tenant;
end $$;

-- "Clear data and start fresh" (Admin only): removes bills, stock and the audit log; keeps customers,
-- users, settings, stores and serial rules. Suppliers, products and metal rates only when asked.
-- Same rules as clearTransactions() in src/lib/clearData.ts (Local Mode).
create or replace function public.jwms_clear_transactions(
  p_clear_suppliers boolean, p_clear_products boolean, p_clear_rates boolean, p_restart_numbers boolean
) returns void
language plpgsql security definer set search_path = public as $$
declare v_tenant text := public.jwms_app_tenant();
begin
  if v_tenant is null or public.jwms_app_role() is distinct from 'admin' then
    perform public.jwms_deny('only an Admin can clear data.');
  end if;
  perform set_config('jwms.allow_reset', 'on', true);
  delete from public.jwms_item_photos where tenant_id = v_tenant
    and (owner_type = 'stock_item' or (p_clear_products and owner_type = 'product'));
  delete from public.jwms_invoice_attachments where tenant_id = v_tenant;
  delete from public.jwms_audit_logs where tenant_id = v_tenant;
  delete from public.jwms_urd_adjustments where tenant_id = v_tenant;
  delete from public.jwms_urd_bill_items where tenant_id = v_tenant;
  delete from public.jwms_urd_bills where tenant_id = v_tenant;
  delete from public.jwms_store_transfers where tenant_id = v_tenant;
  delete from public.jwms_stock_movements where tenant_id = v_tenant;
  delete from public.jwms_payments where tenant_id = v_tenant;
  delete from public.jwms_returns where tenant_id = v_tenant;
  delete from public.jwms_sale_items where tenant_id = v_tenant;
  delete from public.jwms_stock_items where tenant_id = v_tenant;
  delete from public.jwms_sales where tenant_id = v_tenant;
  delete from public.jwms_purchase_items where tenant_id = v_tenant;
  delete from public.jwms_purchases where tenant_id = v_tenant;
  if p_clear_suppliers then delete from public.jwms_suppliers where tenant_id = v_tenant; end if;
  if p_clear_products then delete from public.jwms_products where tenant_id = v_tenant; end if;
  if p_clear_rates then delete from public.jwms_metal_rates where tenant_id = v_tenant; end if;
  if p_restart_numbers then
    update public.jwms_shop_settings
       set next_invoice_number = 1001, next_stock_seq = 1001, next_purchase_seq = 1,
           next_return_seq = 1, next_urd_seq = 1, updated_at = now()
     where tenant_id = v_tenant;
  end if;
  perform set_config('jwms.allow_reset', '', true);
end $$;

-- Starting data for a new tenant: shop settings, a Main Store and the ABC serial rule.
create or replace function public.jwms_init_tenant_data(p_tenant_id text, p_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.jwms_shop_settings (tenant_id, id, shop_name) values (p_tenant_id, 'shop_1', p_name)
  on conflict do nothing;
  insert into public.jwms_stores (tenant_id, id, code, name) values (p_tenant_id, 'store_main', 'MAIN', 'Main Store')
  on conflict do nothing;
  insert into public.jwms_serial_prefix_rules (tenant_id, id, match_text, prefix, digits, priority)
  values (p_tenant_id, 'spr_abc', 'ABC', 'ABC-', 6, 1)
  on conflict do nothing;
end $$;
revoke all on function public.jwms_init_tenant_data(text, text) from public, anon, authenticated;

create or replace function public.jwms_sa_list_tenants() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.jwms_is_super_admin() then
    perform public.jwms_deny('only the Super Admin manages tenants.');
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', t.id, 'code', t.code, 'name', t.name, 'active', t.active,
      'created_at', t.created_at, 'updated_at', t.updated_at,
      'admins', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name, 'email', u.email, 'active', u.active) order by u.created_at)
                          from public.jwms_users u where u.tenant_id = t.id and u.role = 'admin'), '[]'::jsonb))
      order by t.created_at)
    from public.jwms_tenants t), '[]'::jsonb);
end $$;

create or replace function public.jwms_sa_save_tenant(p_id text, p_code text, p_name text, p_active boolean) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_name text := btrim(coalesce(p_name, ''));
  v_id text := nullif(btrim(coalesce(p_id, '')), '');
begin
  if not public.jwms_is_super_admin() then
    perform public.jwms_deny('only the Super Admin manages tenants.');
  end if;
  if v_name = '' or v_code !~ '^[A-Z0-9_-]{2,20}$' then
    raise exception 'Tenant code (2 to 20 letters, digits, - or _) and name are required.';
  end if;
  if v_id is null then
    v_id := 'tnt_' || substr(md5(random()::text || clock_timestamp()::text), 1, 12);
    insert into public.jwms_tenants (id, code, name, active) values (v_id, v_code, v_name, coalesce(p_active, true));
    perform public.jwms_init_tenant_data(v_id, v_name);
  else
    update public.jwms_tenants set code = v_code, name = v_name, active = coalesce(p_active, active), updated_at = now()
     where id = v_id;
    if not found then
      raise exception 'Tenant not found.';
    end if;
  end if;
  return v_id;
end $$;

-- Adds an Admin user to a tenant. The person then signs up with this email.
create or replace function public.jwms_sa_add_tenant_admin(p_tenant_id text, p_name text, p_email text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_id text := 'usr_' || substr(md5(random()::text || clock_timestamp()::text), 1, 12);
begin
  if not public.jwms_is_super_admin() then
    perform public.jwms_deny('only the Super Admin manages tenants.');
  end if;
  if not exists (select 1 from public.jwms_tenants where id = p_tenant_id) then
    raise exception 'Tenant not found.';
  end if;
  if btrim(coalesce(p_name, '')) = '' or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'A name and a valid email are required.';
  end if;
  if exists (select 1 from public.jwms_users where lower(email) = v_email)
     or exists (select 1 from public.jwms_platform_admins where lower(email) = v_email) then
    raise exception 'This email is already used by another login.';
  end if;
  perform public.jwms_init_tenant_data(p_tenant_id, (select name from public.jwms_tenants where id = p_tenant_id));
  insert into public.jwms_users (tenant_id, id, name, email, role, pin, active)
  values (p_tenant_id, v_id, btrim(p_name), v_email, 'admin', '', true);
  return v_id;
end $$;

-- First-time password set-up without a confirmation email (used only by the
-- jwms-set-password Edge Function, which runs with the service role).
-- Says whether an email may set its first password:
--   not_registered  the email is not an active user of an active shop
--   new             registered, and NO login with this email exists yet: create it
--   has_password    a login with this email already exists (in this app or in any
--                   other app of the project): it is never changed; sign in with it
create or replace function public.jwms_password_setup_state(p_email text) returns jsonb
language plpgsql stable security definer set search_path = public, auth as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
begin
  if not exists (
    select 1 from public.jwms_users u join public.jwms_tenants t on t.id = u.tenant_id
     where u.active and t.active and lower(u.email) = v_email) then
    return jsonb_build_object('state', 'not_registered');
  end if;
  -- Existing logins are only looked at, never changed.
  if exists (select 1 from auth.users where lower(email) = v_email) then
    return jsonb_build_object('state', 'has_password');
  end if;
  return jsonb_build_object('state', 'new');
end $$;
revoke all on function public.jwms_password_setup_state(text) from public, anon, authenticated;
do $$ begin
  grant execute on function public.jwms_password_setup_state(text) to service_role;
exception when undefined_object then null; end $$;

-- ---------------------------------------------------------------------
-- 9. Item photos (saved through these functions only)
-- ---------------------------------------------------------------------

create or replace function public.jwms_save_item_photo(
  p_owner_type text, p_owner_id text, p_data_url text, p_mime_type text, p_width integer, p_height integer
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant text := public.jwms_app_tenant();
  v_id text := p_owner_type || ':' || p_owner_id;
  v_now timestamptz := now();
  v_size integer;
begin
  if v_tenant is null then
    perform public.jwms_deny('your login is not an active user of an active shop.');
  end if;
  if p_owner_type not in ('product', 'stock_item') or coalesce(p_owner_id, '') = '' then
    raise exception 'Unknown item for this photo.';
  end if;
  if length(coalesce(p_data_url, '')) > 400000 then
    raise exception 'Photo too large. Please use a smaller picture.';
  end if;
  if p_owner_type = 'product' and not exists (select 1 from public.jwms_products where tenant_id = v_tenant and id = p_owner_id) then
    raise exception 'Item not saved yet.';
  end if;
  if p_owner_type = 'stock_item' and not exists (select 1 from public.jwms_stock_items where tenant_id = v_tenant and id = p_owner_id) then
    raise exception 'Item not saved yet.';
  end if;
  v_size := greatest(1, (length(p_data_url) - position(',' in p_data_url)) * 3 / 4);
  insert into public.jwms_item_photos as t
    (tenant_id, id, owner_type, product_id, stock_item_id, data_url, mime_type, width, height, size_bytes, created_by, created_at, updated_at)
  values
    (v_tenant, v_id, p_owner_type,
     case when p_owner_type = 'product' then p_owner_id end,
     case when p_owner_type = 'stock_item' then p_owner_id end,
     p_data_url, p_mime_type, p_width, p_height, v_size, coalesce(public.jwms_app_user_name(), ''), v_now, v_now)
  on conflict (tenant_id, id) do update set
    data_url = excluded.data_url, mime_type = excluded.mime_type, width = excluded.width,
    height = excluded.height, size_bytes = excluded.size_bytes, created_by = excluded.created_by,
    updated_at = v_now;
  return jsonb_build_object('id', v_id, 'updated_at', v_now);
end $$;

create or replace function public.jwms_delete_item_photo(p_owner_type text, p_owner_id text) returns void
language plpgsql security definer set search_path = public as $$
declare v_tenant text := public.jwms_app_tenant();
begin
  if v_tenant is null then
    perform public.jwms_deny('your login is not an active user of an active shop.');
  end if;
  delete from public.jwms_item_photos where tenant_id = v_tenant and id = p_owner_type || ':' || p_owner_id;
end $$;

-- Optional photo per sales bill / purchase (card slip, supplier bill...). Sales
-- roles attach to sales bills, purchase roles to purchases. Each change is logged.
create or replace function public.jwms_save_invoice_attachment(
  p_owner_type text, p_owner_id text, p_data_url text, p_mime_type text, p_width integer, p_height integer
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tenant text := public.jwms_app_tenant();
  v_role text := public.jwms_app_role();
  v_id text := p_owner_type || ':' || p_owner_id;
  v_now timestamptz := now();
  v_number text;
  v_replaced boolean;
begin
  if v_tenant is null then
    perform public.jwms_deny('your login is not an active user of an active shop.');
  end if;
  if p_owner_type = 'sale' then
    if v_role not in ('admin', 'manager', 'sales') then
      perform public.jwms_deny('your role cannot change sales bills.');
    end if;
    select invoice_number into v_number from public.jwms_sales where tenant_id = v_tenant and id = p_owner_id;
  elsif p_owner_type = 'purchase' then
    if v_role not in ('admin', 'manager', 'purchase') then
      perform public.jwms_deny('your role cannot change purchases.');
    end if;
    select purchase_number into v_number from public.jwms_purchases where tenant_id = v_tenant and id = p_owner_id;
  else
    raise exception 'Unknown bill for this attachment.';
  end if;
  if v_number is null then
    raise exception 'Bill not saved yet.';
  end if;
  if length(coalesce(p_data_url, '')) > 600000 then
    raise exception 'Attachment too large. Please use a smaller picture.';
  end if;
  v_replaced := exists (select 1 from public.jwms_invoice_attachments where tenant_id = v_tenant and id = v_id);
  insert into public.jwms_invoice_attachments as t
    (tenant_id, id, owner_type, owner_id, data_url, mime_type, width, height, size_bytes, created_by, created_at, updated_at)
  values
    (v_tenant, v_id, p_owner_type, p_owner_id, p_data_url, p_mime_type, p_width, p_height,
     greatest(1, (length(p_data_url) - position(',' in p_data_url)) * 3 / 4),
     coalesce(public.jwms_app_user_name(), ''), v_now, v_now)
  on conflict (tenant_id, id) do update set
    data_url = excluded.data_url, mime_type = excluded.mime_type, width = excluded.width, height = excluded.height,
    size_bytes = excluded.size_bytes, created_by = excluded.created_by, updated_at = v_now;
  insert into public.jwms_audit_logs (tenant_id, id, entity_type, entity_id, entity_number, action, summary, changes, user_name, created_at)
  values (v_tenant, 'aud_' || replace(gen_random_uuid()::text, '-', ''), p_owner_type, p_owner_id, v_number, 'attachment',
          case when v_replaced then 'Attachment replaced' else 'Attachment added' end, '[]',
          coalesce(public.jwms_app_user_name(), ''), v_now);
  return jsonb_build_object('id', v_id, 'updated_at', v_now);
end $$;

create or replace function public.jwms_delete_invoice_attachment(p_owner_type text, p_owner_id text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_tenant text := public.jwms_app_tenant();
  v_role text := public.jwms_app_role();
  v_number text;
begin
  if v_tenant is null then
    perform public.jwms_deny('your login is not an active user of an active shop.');
  end if;
  if (p_owner_type = 'sale' and v_role not in ('admin', 'manager', 'sales'))
     or (p_owner_type = 'purchase' and v_role not in ('admin', 'manager', 'purchase')) then
    perform public.jwms_deny('your role cannot change this bill.');
  end if;
  delete from public.jwms_invoice_attachments where tenant_id = v_tenant and id = p_owner_type || ':' || p_owner_id;
  if found then
    select coalesce(
      (select invoice_number from public.jwms_sales where p_owner_type = 'sale' and tenant_id = v_tenant and id = p_owner_id),
      (select purchase_number from public.jwms_purchases where p_owner_type = 'purchase' and tenant_id = v_tenant and id = p_owner_id),
      '') into v_number;
    insert into public.jwms_audit_logs (tenant_id, id, entity_type, entity_id, entity_number, action, summary, changes, user_name, created_at)
    values (v_tenant, 'aud_' || replace(gen_random_uuid()::text, '-', ''), p_owner_type, p_owner_id, v_number, 'attachment',
            'Attachment removed', '[]', coalesce(public.jwms_app_user_name(), ''), now());
  end if;
end $$;


-- ---------------------------------------------------------------------
-- 10. Row level security: users read only their tenant's rows, and only
--     the tables their role may open. Nobody writes tables directly.
-- ---------------------------------------------------------------------

do $$
declare t text;
begin
  foreach t in array public.jwms_business_tables() loop
    execute format('alter table public.%I enable row level security', 'jwms_' || t);
    execute format('drop policy if exists "tenant users can read" on public.%I', 'jwms_' || t);
    execute format(
      'create policy "tenant users can read" on public.%I for select to authenticated '
      || 'using ((select public.jwms_require_read(%L)) and tenant_id = (select public.jwms_app_tenant()))', 'jwms_' || t, t);
    execute format('revoke insert, update, delete, truncate on public.%I from anon, authenticated', 'jwms_' || t);
    execute format('revoke all on public.%I from anon', 'jwms_' || t);
    execute format('grant select on public.%I to authenticated', 'jwms_' || t);
  end loop;
end $$;

alter table public.jwms_tenants enable row level security;
drop policy if exists "tenant users see their tenant" on public.jwms_tenants;
create policy "tenant users see their tenant" on public.jwms_tenants for select to authenticated
  using (id = (select public.jwms_app_tenant()));
revoke all on public.jwms_tenants from anon;
revoke insert, update, delete, truncate on public.jwms_tenants from authenticated;
grant select on public.jwms_tenants to authenticated;

-- Nobody reads platform_admins through the API (no policy); the Super Admin is invisible to tenants.
alter table public.jwms_platform_admins enable row level security;
revoke all on public.jwms_platform_admins from anon, authenticated;

-- Functions: signed-in users only.
do $$
declare f text;
begin
  foreach f in array array[
    'public.jwms_apply_changeset(jsonb)', 'public.jwms_reset_business_data()', 'public.jwms_whoami()',
    'public.jwms_clear_transactions(boolean, boolean, boolean, boolean)',
    'public.jwms_reserve_serials(text, integer)', 'public.jwms_sa_list_tenants()',
    'public.jwms_sa_save_tenant(text, text, text, boolean)', 'public.jwms_sa_add_tenant_admin(text, text, text)',
    'public.jwms_save_item_photo(text, text, text, text, integer, integer)', 'public.jwms_delete_item_photo(text, text)',
    'public.jwms_save_invoice_attachment(text, text, text, text, integer, integer)', 'public.jwms_delete_invoice_attachment(text, text)',
    'public.jwms_app_role()', 'public.jwms_app_tenant()', 'public.jwms_is_super_admin()', 'public.jwms_can_read(text)']
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 11. Realtime: other counters of the same shop see saves live.
--     Supabase Realtime applies the read policies above, so a user only
--     receives changes of their own tenant and of tables their role may open.
-- ---------------------------------------------------------------------

do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime' and not puballtables) then
    raise notice 'Realtime publication not found; live updates are off.';
    return;
  end if;
  foreach t in array array['users','shop_settings','metal_rates','products','suppliers','customers','stores',
                           'serial_prefix_rules','purchases','purchase_items','sales','sale_items','returns',
                           'stock_items','payments','stock_movements','store_transfers','urd_bills',
                           'urd_bill_items','urd_adjustments','audit_logs'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'jwms_' || t) then
      begin
        execute format('alter publication supabase_realtime add table public.%I', 'jwms_' || t);
      exception when others then
        raise notice 'Realtime not enabled for %: %', t, sqlerrm;
      end;
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 12. Backfill (for databases upgraded from the single-shop version)
--     Safe to run again: it only fills what is missing.
-- ---------------------------------------------------------------------

-- Each tenant has a Main Store, and stock without a store is in it.
insert into public.jwms_stores (tenant_id, id, code, name)
select t.id, 'store_main', 'MAIN', 'Main Store' from public.jwms_tenants t
 where not exists (select 1 from public.jwms_stores s where s.tenant_id = t.id);

update public.jwms_stock_items si
   set store_id = (select s.id from public.jwms_stores s where s.tenant_id = si.tenant_id
                   order by (s.id = 'store_main') desc, s.created_at limit 1)
 where si.store_id is null;

-- Each tenant starts with the ABC serial rule (ABC-000001 ...).
insert into public.jwms_serial_prefix_rules (tenant_id, id, match_text, prefix, digits, priority)
select t.id, 'spr_abc', 'ABC', 'ABC-', 6, 1 from public.jwms_tenants t
 where not exists (select 1 from public.jwms_serial_prefix_rules r where r.tenant_id = t.id);
