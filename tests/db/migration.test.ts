import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { applyAs, as, installSchema, newDb, readSql } from './harness';

/**
 * Upgrade path: a database made with the old single-shop schema, holding a
 * sold coin and a stock coin, is upgraded with the migration + new schema.
 * Existing data must land in the Serija tenant and keep working.
 */

let db: PGlite;
const owner = { email: 'owner@shop.test' };
const staff = { email: 'staff@shop.test' };

beforeAll(async () => {
  db = await newDb();
  // Old schema (pgcrypto is not used by it, and PGlite does not ship it by default).
  await db.exec(readSql('tests/fixtures/schema_v1.sql').replace(/create extension[^;]*;/i, ''));
  await db.exec(`
    insert into public.users (id, name, email, role) values
      ('usr_o', 'Owner', 'owner@shop.test', 'owner'), ('usr_s', 'Staff', 'staff@shop.test', 'staff');
    insert into public.shop_settings (id, shop_name) values ('shop_1', 'Sirija Jewellers');
    insert into public.products (id, sku_code, name, metal, purity, weight_grams, type)
      values ('prod_1', 'G10', 'Gold Coin 10g', 'Gold', '24K', 10, 'Coin');
    insert into public.customers (id, name) values ('cust_1', 'Old Customer');
    insert into public.sales (id, invoice_number, sale_date, customer_id, customer_name, tax_mode, subtotal,
      taxable_amount, gst_rate, grand_total, amount_received, payment_status, status)
      values ('sale_1', 'SJ-1001', current_date, 'cust_1', 'Old Customer', 'CGST_SGST', 100, 100, 0, 100, 100, 'paid', 'completed');
    insert into public.stock_items (id, product_id, serial_number, purchase_date, status)
      values ('STK-1', 'prod_1', 'OLD-0001', current_date, 'Available'),
             ('STK-2', 'prod_1', 'OLD-0002', current_date, 'Available');
    insert into public.sale_items (id, sale_id, product_id, stock_item_id, serial_number, product_name, sku_code, metal,
      purity, weight_grams, rate_per_gram, taxable_amount, gst_rate, gst_amount, line_total)
      values ('si_1', 'sale_1', 'prod_1', 'STK-2', 'OLD-0002', 'Gold Coin 10g', 'G10', 'Gold', '24K', 10, 10, 100, 0, 0, 100);
    update public.stock_items set status = 'Sold', sale_id = 'sale_1', sale_item_id = 'si_1' where id = 'STK-2';
    insert into public.payments (id, reference_type, reference_id, payment_date, mode, amount)
      values ('pay_1', 'sale', 'sale_1', current_date, 'UPI', 100);
  `);
  await db.exec(readSql('supabase/migrations/2026-12-06_multitenant_upgrade.sql'));
  await installSchema(db);
}, 120_000);

describe('upgrade from the single-shop schema', () => {
  it('moves every row into the Serija tenant, in jwms_ tables', async () => {
    const t = await db.query<{ id: string; code: string; name: string }>('select id, code, name from public.jwms_tenants');
    expect(t.rows).toEqual([{ id: 'serija', code: 'SERIJA', name: 'Serija' }]);
    for (const table of ['users', 'shop_settings', 'products', 'customers', 'sales', 'sale_items', 'stock_items', 'payments']) {
      const r = await db.query<{ n: number }>(`select count(*)::int n from public.jwms_${table} where tenant_id <> 'serija'`);
      expect(r.rows[0].n, table).toBe(0);
    }
  });

  it('converts roles: owner → admin, staff → sales', async () => {
    const r = await db.query<{ id: string; role: string }>('select id, role from public.jwms_users order by id');
    expect(r.rows).toEqual([
      { id: 'usr_o', role: 'admin' },
      { id: 'usr_s', role: 'sales' },
    ]);
  });

  it('puts existing stock in a Main Store and adds the ABC rule and new payment modes', async () => {
    const s = await db.query<{ store_id: string }>('select distinct store_id from public.jwms_stock_items');
    expect(s.rows).toEqual([{ store_id: 'store_main' }]);
    const r = await db.query<{ prefix: string }>(`select prefix from public.jwms_serial_prefix_rules`);
    expect(r.rows).toEqual([{ prefix: 'ABC-' }]);
    const m = await db.query<{ modes: string[] }>(`select enabled_payment_modes modes from public.jwms_shop_settings`);
    expect(m.rows[0].modes).toContain('URD (Old Gold)');
  });

  it('existing users can sign in and keep working with their data', async () => {
    const who = await as(db, owner, (tx) => tx.query<{ w: Record<string, unknown> }>('select public.jwms_whoami() w'));
    expect(who.rows[0].w).toMatchObject({ tenant_id: 'serija', role: 'admin' });
    const sales = await as(db, staff, (tx) => tx.query<{ invoice_number: string }>('select invoice_number from public.jwms_sales'));
    expect(sales.rows).toEqual([{ invoice_number: 'SJ-1001' }]);
    const now = new Date().toISOString();
    await applyAs(db, staff, {
      upserts: { customers: [{ id: 'cust_2', name: 'New', mobile: '', address: '', gstin: '', pan: '', created_at: now, updated_at: now }] },
      deletes: {},
    });
  });

  it('old rules still hold: a sold coin cannot be sold again', async () => {
    await expect(db.query(`update public.jwms_stock_items set sale_item_id = 'si_9' where id = 'STK-2'`)).rejects.toThrow(/already sold/);
  });

  it('running the schema again changes nothing', async () => {
    await installSchema(db);
    const r = await db.query<{ n: number }>('select count(*)::int n from public.jwms_stores');
    expect(r.rows[0].n).toBe(1);
  });
});

describe('sharing a Supabase project with another app', () => {
  it('leaves the other app’s own tables (e.g. its "users") alone and keeps every object prefixed', async () => {
    const other = await newDb();
    await other.exec(`create table public.users (id serial primary key, username text);
                      insert into public.users (username) values ('someone-else');`);
    await installSchema(other);
    const r = await other.query<{ username: string }>('select username from public.users');
    expect(r.rows).toEqual([{ username: 'someone-else' }]);
    const tables = await other.query<{ t: string }>(
      `select tablename t from pg_tables where schemaname = 'public' and tablename <> 'users' and tablename not like 'jwms\_%'`
    );
    expect(tables.rows).toEqual([]);
    const fns = await other.query<{ f: string }>(
      `select p.proname f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname not like 'jwms\_%'`
    );
    expect(fns.rows).toEqual([]);
    const idx = await other.query<{ i: string }>(
      `select indexname i from pg_indexes where schemaname = 'public' and tablename like 'jwms\_%' and indexname not like 'jwms\_%'`
    );
    expect(idx.rows).toEqual([]);
  });
});

describe('the upgrade script on a database that is not the old jewellery app', () => {
  it('refuses and changes nothing', async () => {
    const other = await newDb();
    await other.exec(`create table public.users (id serial primary key, username text);
                      create table public.sales (id serial primary key, total numeric);
                      insert into public.users (username) values ('someone-else');`);
    await expect(other.exec(readSql('supabase/migrations/2026-12-06_multitenant_upgrade.sql'))).rejects.toThrow(/not the old single-shop/);
    await other.exec('rollback').catch(() => undefined);
    const r = await other.query<{ username: string }>('select username from public.users');
    expect(r.rows).toEqual([{ username: 'someone-else' }]);
    const t = await other.query<{ n: number }>(`select count(*)::int n from pg_tables where tablename like 'jwms\_%'`);
    expect(t.rows[0].n).toBe(0);
  });
});
