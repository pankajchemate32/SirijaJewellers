import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { applyAs, as, failure, installSchema, newDb, seedTenants, SUPER } from './harness';

/**
 * Database rules of supabase/schema.sql, run on real PostgreSQL (PGlite):
 * tenant isolation, role permissions (403 = SQLSTATE 42501), URD balance
 * adjustment and purchase serial numbers.
 */

const now = new Date().toISOString();
const today = now.slice(0, 10);

let db: PGlite;
let tenants: Record<string, string>;
let users: Awaited<ReturnType<typeof seedTenants>>['users'];

beforeAll(async () => {
  db = await newDb();
  await installSchema(db);
  ({ tenants, users } = await seedTenants(db));
}, 120_000);

const customer = (id: string, name: string) => ({
  id, name, mobile: '', address: '', gstin: '', pan: '', created_at: now, updated_at: now,
});

const sale = (id: string, customerId: string, total: number, number: string) => ({
  id, invoice_number: number, sale_date: today, customer_id: customerId, customer_name: 'C', customer_mobile: '',
  customer_gstin: '', customer_address: '', customer_pan: '', is_walk_in: false, tax_mode: 'CGST_SGST',
  subtotal: total, discount_total: 0, taxable_amount: total, gst_rate: 0, cgst_amount: 0, sgst_amount: 0,
  igst_amount: 0, gst_total: 0, grand_total: total, amount_received: total, balance_due: 0,
  payment_status: 'paid', notes: '', gold_rate_snapshot: 0, silver_rate_snapshot: 0, status: 'completed',
  created_by: 'test', created_at: now, updated_at: now,
});

const payment = (id: string, saleId: string, mode: string, amount: number) => ({
  id, reference_type: 'sale', reference_id: saleId, party_id: null, party_name: 'C', payment_date: today,
  mode, amount, notes: '', created_by: 'test', created_at: now,
});

const urdBill = (id: string, customerId: string, total: number, number: string) => ({
  id, urd_number: number, customer_id: customerId, customer_name: 'C', customer_mobile: '', urd_date: today,
  notes: '', total_amount: total, status: 'active', created_by: 'test', created_at: now, updated_at: now,
});

const count = async (who: { email: string } | null, sql: string, params: unknown[] = []) =>
  as(db, who, async (tx) => Number((await tx.query<{ n: number }>(sql, params)).rows[0].n));

describe('sign-in and Super Admin', () => {
  it('whoami tells the app who is signed in', async () => {
    const sa = await as(db, SUPER, (tx) => tx.query<{ w: Record<string, unknown> }>('select public.jwms_whoami() as w'));
    expect(sa.rows[0].w.super_admin).toBe(true);
    const admin = await as(db, users.alphaAdmin, (tx) => tx.query<{ w: Record<string, unknown> }>('select public.jwms_whoami() as w'));
    expect(admin.rows[0].w).toMatchObject({ super_admin: false, tenant_id: tenants.ALPHA, role: 'admin', tenant_active: true });
    const stranger = await as(db, { email: 'nobody@x.test' }, (tx) => tx.query<{ w: Record<string, unknown> }>('select public.jwms_whoami() as w'));
    expect(stranger.rows[0].w.tenant_id).toBeUndefined();
  });

  it('a new tenant gets shop settings, a Main Store and the ABC serial rule', async () => {
    expect(await count(users.betaAdmin, 'select count(*) n from public.jwms_stores')).toBe(1);
    expect(await count(users.betaAdmin, `select count(*) n from public.jwms_serial_prefix_rules where match_text = 'ABC'`)).toBe(1);
    const shop = await as(db, users.betaAdmin, (tx) => tx.query<{ shop_name: string }>('select shop_name from public.jwms_shop_settings'));
    expect(shop.rows[0].shop_name).toBe('Beta Bullion');
  });

  it('only the Super Admin can manage tenants', async () => {
    const err = await failure(as(db, users.alphaAdmin, (tx) => tx.query('select public.jwms_sa_list_tenants()')));
    expect(err.code).toBe('42501');
    const err2 = await failure(as(db, users.alphaAdmin, (tx) => tx.query(`select public.jwms_sa_save_tenant(null, 'HACK', 'Hack', true)`)));
    expect(err2.code).toBe('42501');
    const list = await as(db, SUPER, (tx) => tx.query<{ t: unknown[] }>('select public.jwms_sa_list_tenants() t'));
    expect(list.rows[0].t).toHaveLength(2);
  });

  it('the Super Admin is invisible to tenant users and sees no business data', async () => {
    const err = await failure(as(db, users.alphaAdmin, (tx) => tx.query('select * from public.jwms_platform_admins')));
    expect(err.message).toMatch(/permission denied/);
    expect(await count(SUPER, 'select count(*) n from public.jwms_users')).toBe(0);
  });

  it('a deactivated tenant cannot read or write', async () => {
    await as(db, SUPER, (tx) => tx.query(`select public.jwms_sa_save_tenant($1, 'BETA', 'Beta Bullion', false)`, [tenants.BETA]));
    expect(await count(users.betaAdmin, 'select count(*) n from public.jwms_stores')).toBe(0);
    const err = await failure(applyAs(db, users.betaAdmin, { upserts: { customers: [customer('cx', 'X')] }, deletes: {} }));
    expect(err.code).toBe('42501');
    await as(db, SUPER, (tx) => tx.query(`select public.jwms_sa_save_tenant($1, 'BETA', 'Beta Bullion', true)`, [tenants.BETA]));
    expect(await count(users.betaAdmin, 'select count(*) n from public.jwms_stores')).toBe(1);
  });
});

describe('tenant isolation', () => {
  it('the same id in two tenants is two separate rows, and each tenant sees only its own', async () => {
    await applyAs(db, users.alphaAdmin, { upserts: { customers: [customer('cust_1', 'Alpha Customer')] }, deletes: {} });
    await applyAs(db, users.betaAdmin, { upserts: { customers: [customer('cust_1', 'Beta Customer')] }, deletes: {} });
    const a = await as(db, users.alphaAdmin, (tx) => tx.query<{ name: string }>('select name from public.jwms_customers'));
    const b = await as(db, users.betaAdmin, (tx) => tx.query<{ name: string }>('select name from public.jwms_customers'));
    expect(a.rows.map((r) => r.name)).toEqual(['Alpha Customer']);
    expect(b.rows.map((r) => r.name)).toEqual(['Beta Customer']);
  });

  it('a tenant_id sent by the app is ignored: rows always land in the signed-in tenant', async () => {
    await applyAs(db, users.alphaAdmin, {
      upserts: { customers: [{ ...customer('cust_1', 'Overwritten?'), tenant_id: tenants.BETA }] },
      deletes: {},
    });
    const b = await as(db, users.betaAdmin, (tx) => tx.query<{ name: string }>('select name from public.jwms_customers'));
    expect(b.rows.map((r) => r.name)).toEqual(['Beta Customer']);
    const a = await as(db, users.alphaAdmin, (tx) => tx.query<{ name: string }>('select name from public.jwms_customers'));
    expect(a.rows.map((r) => r.name)).toEqual(['Overwritten?']);
  });

  it('a row cannot reference another tenant’s row', async () => {
    // Beta has a URD bill customer only in Alpha? No: cust_beta_only exists only in Beta.
    await applyAs(db, users.betaAdmin, { upserts: { customers: [customer('cust_beta_only', 'B only')] }, deletes: {} });
    const err = await failure(
      applyAs(db, users.alphaAdmin, { upserts: { urd_bills: [urdBill('urd_x', 'cust_beta_only', 100, 'URD-X')] }, deletes: {} })
    );
    expect(err.message).toMatch(/foreign key|fk_urd_customer/);
  });

  it('users cannot write tables directly', async () => {
    const err = await failure(
      as(db, users.alphaAdmin, (tx) =>
        tx.query(`insert into public.jwms_customers (tenant_id, id, name) values ($1, 'direct', 'Direct')`, [tenants.ALPHA])
      )
    );
    expect(err.message).toMatch(/permission denied|row-level security/);
  });

  it('item photos and resets stay inside the tenant', async () => {
    const before = await count(users.betaAdmin, 'select count(*) n from public.jwms_customers');
    await as(db, users.alphaAdmin, (tx) => tx.query('select public.jwms_reset_business_data()'));
    expect(await count(users.alphaAdmin, 'select count(*) n from public.jwms_customers')).toBe(0);
    expect(await count(users.betaAdmin, 'select count(*) n from public.jwms_customers')).toBe(before);
    // Put Alpha's starting data back for the next tests.
    await db.query(`select public.jwms_init_tenant_data($1, 'Alpha Jewellers')`, [tenants.ALPHA]);
  });
});

describe('role permissions (refusals are SQLSTATE 42501 = HTTP 403)', () => {
  it('pages a role cannot open: reading the table is refused with 403', async () => {
    await applyAs(db, users.alphaAdmin, {
      upserts: {
        customers: [customer('cust_r', 'R')],
        suppliers: [{ id: 'sup_r', name: 'R Traders', contact_number: '', address: '', gstin: '', supplier_type: 'Other', created_at: now, updated_at: now }],
      },
      deletes: {},
    });
    const read = (who: { email: string }, table: string) =>
      failure(as(db, who, (tx) => tx.query(`select * from public.${table}`)));
    expect((await read(users.alphaPurchase, 'jwms_customers')).code).toBe('42501');
    expect((await read(users.alphaSales, 'jwms_suppliers')).code).toBe('42501');
    // A login that is not a user of this app (e.g. of another app in the same project).
    // It sees no rows of this app at all.
    expect(await count({ email: 'other-app-user@x.test' }, 'select count(*) n from public.jwms_customers')).toBe(0);
    expect(await count({ email: 'other-app-user@x.test' }, 'select count(*) n from public.jwms_users')).toBe(0);
    // Allowed tables read normally.
    expect(await count(users.alphaSales, 'select count(*) n from public.jwms_customers')).toBeGreaterThan(0);
    expect(await count(users.alphaPurchase, 'select count(*) n from public.jwms_suppliers')).toBeGreaterThan(0);
  });

  it('Sales cannot write purchases or suppliers; Purchase cannot write sales, customers or URD', async () => {
    const supplier = { id: 'sup_1', name: 'ABC Traders', contact_number: '', address: '', gstin: '', supplier_type: 'Other', created_at: now, updated_at: now };
    expect((await failure(applyAs(db, users.alphaSales, { upserts: { suppliers: [supplier] }, deletes: {} }))).code).toBe('42501');
    expect((await failure(applyAs(db, users.alphaPurchase, { upserts: { customers: [customer('c9', 'X')] }, deletes: {} }))).code).toBe('42501');
    expect(
      (await failure(applyAs(db, users.alphaPurchase, { upserts: { urd_bills: [urdBill('u9', 'cust_r', 10, 'URD-9')] }, deletes: {} }))).code
    ).toBe('42501');
    await applyAs(db, users.alphaPurchase, { upserts: { suppliers: [supplier] }, deletes: {} });
  });

  it('only an Admin changes settings; other roles may only move counters forward', async () => {
    const shop = await as(db, users.alphaAdmin, (tx) => tx.query<Record<string, unknown>>('select * from public.jwms_shop_settings'));
    const row = { ...shop.rows[0] } as Record<string, unknown>;
    delete row.tenant_id;
    expect(
      (await failure(applyAs(db, users.alphaManager, { upserts: { shop_settings: [{ ...row, shop_name: 'Renamed' }] }, deletes: {} }))).code
    ).toBe('42501');
    await applyAs(db, users.alphaSales, {
      upserts: { shop_settings: [{ ...row, next_invoice_number: Number(row.next_invoice_number) + 1 }] },
      deletes: {},
    });
    await applyAs(db, users.alphaAdmin, { upserts: { shop_settings: [{ ...row, shop_name: 'Alpha Gold' }] }, deletes: {} });
  });

  it('a Manager manages users but cannot create or change an Admin', async () => {
    const u = { id: 'usr_x', name: 'X', email: 'x@alpha.test', role: 'admin', pin: '', active: true, created_at: now, updated_at: now };
    expect((await failure(applyAs(db, users.alphaManager, { upserts: { users: [u] }, deletes: {} }))).code).toBe('42501');
    await applyAs(db, users.alphaManager, { upserts: { users: [{ ...u, role: 'sales' }] }, deletes: {} });
    expect((await failure(applyAs(db, users.alphaSales, { upserts: { users: [{ ...u, role: 'sales', name: 'Y' }] }, deletes: {} }))).code).toBe('42501');
  });

  it('serial rules are Admin only, store master is Admin/Manager only', async () => {
    const rule = { id: 'spr_x', match_text: 'XYZ', prefix: 'XYZ-', digits: 6, priority: 5, active: true, created_at: now, updated_at: now };
    expect((await failure(applyAs(db, users.alphaManager, { upserts: { serial_prefix_rules: [rule] }, deletes: {} }))).code).toBe('42501');
    const store = { id: 'store_2', code: 'S2', name: 'Branch', address: '', active: true, created_at: now, updated_at: now };
    expect((await failure(applyAs(db, users.alphaPurchase, { upserts: { stores: [store] }, deletes: {} }))).code).toBe('42501');
    await applyAs(db, users.alphaManager, { upserts: { stores: [store] }, deletes: {} });
  });

  it('only Admin/Manager can adjust stock', async () => {
    const move = {
      id: 'mv_adj', stock_item_id: 'none', product_id: 'none', serial_number: 'X', movement_type: 'ADJUSTMENT',
      reference_type: 'ADJUSTMENT', reference_id: 'x', reference_number: '', previous_status: 'Available',
      new_status: 'Damaged', notes: '', created_by: 't', created_at: now,
    };
    expect((await failure(applyAs(db, users.alphaPurchase, { upserts: { stock_movements: [move] }, deletes: {} }))).code).toBe('42501');
  });
});

describe('URD balance adjustment', () => {
  beforeAll(async () => {
    await applyAs(db, users.alphaSales, {
      upserts: { customers: [customer('cust_u', 'URD Customer')], urd_bills: [urdBill('urd_1', 'cust_u', 1000, 'URD-0001')] },
      deletes: {},
    });
  });

  it('part of a URD bill can pay a sales bill, linked both ways', async () => {
    await applyAs(db, users.alphaSales, {
      upserts: {
        sales: [sale('sale_1', 'cust_u', 900, 'INV-1')],
        payments: [payment('pay_1a', 'sale_1', 'URD (Old Gold)', 600), payment('pay_1b', 'sale_1', 'Cash', 300)],
        urd_adjustments: [{ id: 'adj_1', urd_bill_id: 'urd_1', sale_id: 'sale_1', payment_id: 'pay_1a', customer_id: 'cust_u', amount: 600, created_by: 't', created_at: now }],
      },
      deletes: {},
    });
    const links = await as(db, users.alphaSales, (tx) =>
      tx.query<{ urd_number: string; invoice_number: string }>(
        `select u.urd_number, s.invoice_number from public.jwms_urd_adjustments a
           join public.jwms_urd_bills u on u.tenant_id = a.tenant_id and u.id = a.urd_bill_id
           join public.jwms_sales s on s.tenant_id = a.tenant_id and s.id = a.sale_id`
      )
    );
    expect(links.rows).toEqual([{ urd_number: 'URD-0001', invoice_number: 'INV-1' }]);
  });

  it('an adjustment can never exceed the remaining balance', async () => {
    const err = await failure(
      applyAs(db, users.alphaSales, {
        upserts: {
          sales: [sale('sale_2', 'cust_u', 500, 'INV-2')],
          payments: [payment('pay_2', 'sale_2', 'URD (Old Gold)', 500)],
          urd_adjustments: [{ id: 'adj_2', urd_bill_id: 'urd_1', sale_id: 'sale_2', payment_id: 'pay_2', customer_id: 'cust_u', amount: 500, created_by: 't', created_at: now }],
        },
        deletes: {},
      })
    );
    expect(err.message).toMatch(/exceeds balance/);
    // Nothing of that bill was saved (one transaction).
    expect(await count(users.alphaSales, `select count(*) n from public.jwms_sales where id = 'sale_2'`)).toBe(0);
  });

  it('the remaining balance can be used exactly', async () => {
    await applyAs(db, users.alphaSales, {
      upserts: {
        sales: [sale('sale_3', 'cust_u', 400, 'INV-3')],
        payments: [payment('pay_3', 'sale_3', 'URD (Old Gold)', 400)],
        urd_adjustments: [{ id: 'adj_3', urd_bill_id: 'urd_1', sale_id: 'sale_3', payment_id: 'pay_3', customer_id: 'cust_u', amount: 400, created_by: 't', created_at: now }],
      },
      deletes: {},
    });
  });

  it('a URD payment must be backed by URD bills', async () => {
    const err = await failure(
      applyAs(db, users.alphaSales, {
        upserts: { sales: [sale('sale_4', 'cust_u', 100, 'INV-4')], payments: [payment('pay_4', 'sale_4', 'URD (Old Gold)', 100)] },
        deletes: {},
      })
    );
    expect(err.message).toMatch(/must match the URD bills used/);
  });

  it('another customer’s URD bill cannot be used', async () => {
    await applyAs(db, users.alphaSales, {
      upserts: { customers: [customer('cust_v', 'V')], urd_bills: [urdBill('urd_2', 'cust_v', 500, 'URD-0002')] },
      deletes: {},
    });
    const err = await failure(
      applyAs(db, users.alphaSales, {
        upserts: {
          sales: [sale('sale_5', 'cust_u', 100, 'INV-5')],
          payments: [payment('pay_5', 'sale_5', 'URD (Old Gold)', 100)],
          urd_adjustments: [{ id: 'adj_5', urd_bill_id: 'urd_2', sale_id: 'sale_5', payment_id: 'pay_5', customer_id: 'cust_u', amount: 100, created_by: 't', created_at: now }],
        },
        deletes: {},
      })
    );
    expect(err.message).toMatch(/another customer/);
  });

  it('a used URD bill cannot be cancelled; Sales cannot cancel at all', async () => {
    const cancelled = { ...urdBill('urd_1', 'cust_u', 1000, 'URD-0001'), status: 'cancelled', cancel_reason: 'mistake' };
    expect((await failure(applyAs(db, users.alphaSales, { upserts: { urd_bills: [cancelled] }, deletes: {} }))).code).toBe('42501');
    const err = await failure(applyAs(db, users.alphaManager, { upserts: { urd_bills: [cancelled] }, deletes: {} }));
    expect(err.message).toMatch(/already used/);
    // An unused bill can be cancelled by a Manager.
    await applyAs(db, users.alphaManager, {
      upserts: { urd_bills: [{ ...urdBill('urd_2', 'cust_v', 500, 'URD-0002'), status: 'cancelled', cancel_reason: 'entered twice' }] },
      deletes: {},
    });
  });
});

describe('purchase serial numbers', () => {
  const supplier = (id: string, name: string) => ({
    id, name, contact_number: '', address: '', gstin: '', supplier_type: 'Other', created_at: now, updated_at: now,
  });
  const reserve = (who: { email: string }, supplierId: string, n: number) =>
    as(db, who, async (tx) => (await tx.query<{ s: string[] }>('select public.jwms_reserve_serials($1, $2) s', [supplierId, n])).rows[0].s);

  beforeAll(async () => {
    await applyAs(db, users.alphaPurchase, {
      upserts: { suppliers: [supplier('sup_abc', 'Shree abc Bullion'), supplier('sup_other', 'MMTC-PAMP')] },
      deletes: {},
    });
    await applyAs(db, users.betaAdmin, { upserts: { suppliers: [supplier('sup_abc', 'ABC Refinery')] }, deletes: {} });
  });

  it('a supplier whose name contains ABC (any case) gets ABC-000001 and up', async () => {
    expect(await reserve(users.alphaPurchase, 'sup_abc', 3)).toEqual(['ABC-000001', 'ABC-000002', 'ABC-000003']);
    expect(await reserve(users.alphaPurchase, 'sup_abc', 2)).toEqual(['ABC-000004', 'ABC-000005']);
  });

  it('other suppliers get no serial (manual entry) unless a default rule exists', async () => {
    expect(await reserve(users.alphaPurchase, 'sup_other', 2)).toEqual([]);
    await applyAs(db, users.alphaAdmin, {
      upserts: { serial_prefix_rules: [{ id: 'spr_def', match_text: '', prefix: 'AJ-', digits: 5, priority: 50, active: true, created_at: now, updated_at: now }] },
      deletes: {},
    });
    expect(await reserve(users.alphaPurchase, 'sup_other', 1)).toEqual(['AJ-00001']);
  });

  it('counters are per tenant', async () => {
    expect(await reserve(users.betaAdmin, 'sup_abc', 1)).toEqual(['ABC-000001']);
  });

  it('numbers keep growing past 999999', async () => {
    await db.query(`update public.jwms_serial_counters set last_value = 999998 where tenant_id = $1 and prefix = 'ABC-'`, [tenants.ALPHA]);
    expect(await reserve(users.alphaPurchase, 'sup_abc', 2)).toEqual(['ABC-999999', 'ABC-1000000']);
  });

  it('many reservations never repeat a number', async () => {
    const all: string[] = [];
    for (let i = 0; i < 20; i++) all.push(...(await reserve(users.alphaManager, 'sup_abc', 5)));
    expect(new Set(all).size).toBe(all.length);
  });

  it('Sales users cannot reserve serials', async () => {
    expect((await failure(reserve(users.alphaSales, 'sup_abc', 1))).code).toBe('42501');
  });
});

describe('first password without a confirmation email', () => {
  const state = async (email: string) =>
    (await db.query<{ s: { state: string } }>('select public.jwms_password_setup_state($1) s', [email])).rows[0].s.state;

  it('only emails added by an Admin may set a password, and only once', async () => {
    expect(await state('stranger@x.test')).toBe('not_registered');
    expect(await state('sales@alpha.test')).toBe('new');
    // Any existing login with this email (even unconfirmed, or from another app) is never changed.
    await db.query(`insert into auth.users (email) values ('sales@alpha.test')`);
    expect(await state('SALES@alpha.test')).toBe('has_password');
  });

  it('signed-in app users cannot call it (only the server function can)', async () => {
    const err = await failure(as(db, users.alphaAdmin, (tx) => tx.query(`select public.jwms_password_setup_state('x@y.z')`)));
    expect(err.message).toMatch(/permission denied/);
  });
});
