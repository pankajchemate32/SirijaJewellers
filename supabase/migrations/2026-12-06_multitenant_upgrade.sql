-- =====================================================================
-- Upgrade: single-shop database  →  multi-tenant database (version 2)
--
-- Only for a Supabase project that already ran the OLD supabase/schema.sql
-- (one shop, roles owner / staff). A new project does not need this file.
--
-- How to run (SQL Editor):
--   1. Take a backup first (Settings → Backup in the app, and/or a database backup).
--   2. Run this file.
--   3. Run supabase/schema.sql (the new version).
--   4. Create the Super Admin: npm run setup:superadmin
--
-- What it does
--   * creates the jwms_tenants table and the "Serija" tenant (code SERIJA)
--   * puts every existing row into the Serija tenant (tenant_id = 'serija')
--   * changes keys to (tenant_id, id) and makes unique numbers per tenant
--   * converts roles: owner → admin, staff → sales
--   * adds the new payment modes to the shop's payment-mode list
--   * renames every table to jwms_<name> (e.g. users → jwms_users), so this
--     app's tables stay separate from other apps in the same Supabase project
-- schema.sql then adds the new tables (stores, URD, serial rules ...), the
-- references, a Main Store for existing stock and the ABC serial rule.
-- Everything runs in one transaction: if any step fails, nothing changes.
-- =====================================================================

-- !! DO NOT RUN THIS in a Supabase project shared with another app. It renames
-- tables called users, sales, payments ... and drops functions such as
-- app_role(). It refuses to run unless the database looks exactly like the old
-- single-shop jewellery schema.

begin;

do $$
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'shop_settings' and column_name = 'next_stock_seq')
     or not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'sale_items' and column_name = 'purchase_cost_snapshot')
     or not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'stock_movements' and column_name = 'movement_type') then
    raise exception 'This is not the old single-shop jewellery database. Nothing was changed. For a new or shared project run only supabase/schema.sql.';
  end if;
end $$;

create table if not exists public.jwms_tenants (
  id text primary key,
  code text not null check (code ~ '^[A-Z0-9_-]{2,20}$'),
  name text not null check (btrim(name) <> ''),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists jwms_ux_tenants_code on public.jwms_tenants (upper(code));

insert into public.jwms_tenants (id, code, name, active)
values ('serija', 'SERIJA', 'Serija', true)
on conflict (id) do nothing;

do $$
declare
  t text;
  v_tables text[] := array['users','shop_settings','metal_rates','products','suppliers','customers',
    'purchases','purchase_items','sales','sale_items','returns','stock_items','payments',
    'stock_movements','item_photos'];
begin
  foreach t in array v_tables loop
    if to_regclass('public.' || t) is null then
      continue;
    end if;
    if exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = t and column_name = 'tenant_id') then
      raise notice '% already has tenant_id; skipped.', t;
      continue;
    end if;

    -- 1. Every existing row belongs to the Serija tenant.
    execute format('alter table public.%I add column tenant_id text', t);
    -- (the old guard triggers would refuse any change to saved bill lines, so pause them)
    execute format('alter table public.%I disable trigger user', t);
    execute format('update public.%I set tenant_id = %L', t, 'serija');
    execute format('alter table public.%I enable trigger user', t);
    execute format('alter table public.%I alter column tenant_id set not null', t);

    -- 2. Key (id) → (tenant_id, id). CASCADE also drops the old references;
    --    schema.sql adds them back, each including tenant_id.
    execute format('alter table public.%I drop constraint if exists %I cascade', t, t || '_pkey');
  end loop;
end $$;

-- 3. Unique numbers become unique per tenant (schema.sql re-creates them with tenant_id).
alter table public.purchases drop constraint if exists purchases_purchase_number_key;
alter table public.sales drop constraint if exists sales_invoice_number_key;
alter table public.returns drop constraint if exists returns_return_number_key;
alter table public.returns drop constraint if exists returns_sale_item_id_key;
alter table public.stock_items drop constraint if exists fk_stock_sale_item;
drop index if exists public.ux_products_sku;
drop index if exists public.ux_stock_serial;
drop index if exists public.ux_sale_items_active_stock;
drop index if exists public.ux_item_photos_product;
drop index if exists public.ux_item_photos_stock;
-- Lookup indexes are re-created by schema.sql with tenant_id first.
drop index if exists public.ix_metal_rates_lookup;
drop index if exists public.ix_customers_mobile;
drop index if exists public.ix_purchases_supplier;
drop index if exists public.ix_purchases_date;
drop index if exists public.ix_purchase_items_purchase;
drop index if exists public.ix_sales_date;
drop index if exists public.ix_sales_customer;
drop index if exists public.ix_stock_product_status;
drop index if exists public.ix_stock_barcode;
drop index if exists public.ix_sale_items_sale;
drop index if exists public.ix_returns_date;
drop index if exists public.ix_payments_ref;
drop index if exists public.ix_movements_stock;

-- 4. Roles: owner → admin, staff → sales.
alter table public.users drop constraint if exists users_role_check;
update public.users set role = 'admin' where role = 'owner';
update public.users set role = 'sales' where role = 'staff';

-- 5. New payment modes (old payments keep their mode).
update public.shop_settings
   set enabled_payment_modes = array['Cash','Pine Labs Machine','Bank Transfer','URD (Old Gold)']
 where not ('Pine Labs Machine' = any(enabled_payment_modes));

-- 6. Old single-shop functions and policies (schema.sql creates the new ones).
-- (CASCADE also removes the old read policies and guard triggers that use them)
drop index if exists public.ux_users_email;
drop function if exists public.bootstrap_owner(text);
drop function if exists public.app_role() cascade;
drop function if exists public.app_user_name() cascade;
drop function if exists public.apply_changeset(jsonb) cascade;
drop function if exists public.reset_business_data() cascade;
drop function if exists public.save_item_photo(text, text, text, text, integer, integer) cascade;
drop function if exists public.delete_item_photo(text, text) cascade;
drop function if exists public.trg_movements_readonly() cascade;
drop function if exists public.trg_stock_status_guard() cascade;
drop function if exists public.trg_sales_guard() cascade;
drop function if exists public.trg_sale_items_guard() cascade;
drop function if exists public.trg_purchases_guard() cascade;
drop function if exists public.trg_purchase_items_guard() cascade;

-- 7. Rename every table to jwms_<name> and give it its (tenant_id, id) key.
do $$
declare t text;
begin
  foreach t in array array['users','shop_settings','metal_rates','products','suppliers','customers',
    'purchases','purchase_items','sales','sale_items','returns','stock_items','payments',
    'stock_movements','item_photos'] loop
    if to_regclass('public.' || t) is null then
      continue;
    end if;
    execute format('alter table public.%I rename to %I', t, 'jwms_' || t);
    execute format('alter table public.%I add primary key (tenant_id, id)', 'jwms_' || t);
  end loop;
end $$;

commit;

-- Next: run supabase/schema.sql.
