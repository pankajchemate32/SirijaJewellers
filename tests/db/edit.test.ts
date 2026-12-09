import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { applyAs, as, failure, installSchema, newDb, seedTenants } from './harness';
import { createEmptyDatabase, createSeedDatabase } from '../../src/data/seedData';
import { diffDatabase } from '../../src/lib/changeset';
import { applyPurchaseEdit, applySaleEdit, planPurchaseEdit, planSaleEdit, SaleEditInput } from '../../src/lib/billEdit';
import type { DatabaseState } from '../../src/types/database';

/**
 * Admin edit of saved bills, audit log and invoice attachments on real PostgreSQL:
 * the app's own edit plan is sent through jwms_apply_changeset exactly as StoreContext does.
 */

let db: PGlite;
let users: Awaited<ReturnType<typeof seedTenants>>['users'];
let state: DatabaseState; // what the server holds for Alpha (bills part)
const NOW = '2026-12-08T10:00:00.000Z';

beforeAll(async () => {
  db = await newDb();
  await installSchema(db);
  ({ users } = await seedTenants(db));
  const seed = createSeedDatabase();
  const empty = createEmptyDatabase();
  const noStore = <T extends { store_id?: string | null }>(r: T) => ({ ...r, store_id: null });
  state = {
    ...empty,
    products: seed.products, suppliers: seed.suppliers, customers: seed.customers.map((c) => ({ ...c, pan: c.pan ?? '' })),
    purchases: seed.purchases, purchase_items: seed.purchase_items,
    stock_items: seed.stock_items.map(noStore), stock_movements: seed.stock_movements,
    sales: seed.sales.map((s) => ({ ...s, customer_pan: s.customer_pan ?? '' })), sale_items: seed.sale_items, payments: seed.payments,
    next_stock_seq: seed.next_stock_seq,
  };
  const { shop_settings: _s, ...upserts } = diffDatabase(empty, state).upserts;
  await applyAs(db, users.alphaAdmin, { upserts, deletes: {} });
}, 120_000);

function saleInput(s: DatabaseState, saleId: string): SaleEditInput {
  const sale = s.sales.find((x) => x.id === saleId)!;
  return {
    sale_date: sale.sale_date, customer_id: sale.customer_id, customer_name: sale.customer_name, customer_mobile: sale.customer_mobile,
    customer_gstin: sale.customer_gstin || '', customer_pan: sale.customer_pan || '', customer_address: sale.customer_address || '',
    tax_mode: sale.tax_mode, gst_rate: sale.gst_rate, notes: sale.notes,
    items: s.sale_items.filter((i) => i.sale_id === saleId).map((i) => ({
      stock_item_id: i.stock_item_id, rate_per_gram: i.rate_per_gram, making_charges: i.making_charges, discount: i.discount, gst_rate: i.gst_rate,
    })),
    payments: s.payments.filter((p) => p.reference_type === 'sale' && p.reference_id === saleId).map((p) => ({
      existing_id: p.id, mode: p.mode, amount: p.amount, reference_no: p.reference_no,
    })),
  };
}

/** A real edit of sale_3: drop its second coin, add an Available one, take one Cash payment. */
function saleEdit() {
  const input = saleInput(state, 'sale_3');
  const added = state.stock_items.find((s) => s.status === 'Available')!;
  input.items = [input.items[0], { stock_item_id: added.id, rate_per_gram: 7000, making_charges: 0, discount: 0, gst_rate: 3 }];
  input.payments = [{ mode: 'Cash', amount: 1000 }];
  input.sale_date = '2026-01-20';
  const r = planSaleEdit(state, 'sale_3', input, 'Admin', NOW);
  if (!r.ok) throw new Error(r.error);
  const next = applySaleEdit(state, r.plan);
  return { next, changes: diffDatabase(state, next), removedStock: state.sale_items.filter((i) => i.sale_id === 'sale_3')[1].stock_item_id, added };
}

const one = async <T,>(who: { email: string }, sql: string, params: unknown[] = []) =>
  as(db, who, async (tx) => (await tx.query<T>(sql, params)).rows);

describe('admin bill edit', () => {
  it('without edit mode, a saved bill and its lines cannot be changed (even by Admin)', async () => {
    const { changes } = saleEdit();
    const err = await failure(applyAs(db, users.alphaAdmin, { upserts: changes.upserts, deletes: changes.deletes }));
    expect(err.message).toMatch(/cannot be deleted/);
  });

  it('a Manager cannot use edit mode', async () => {
    const { changes } = saleEdit();
    const err = await failure(applyAs(db, users.alphaManager, { ...changes, edit: { kind: 'sale', id: 'sale_3' } }));
    expect(err.code).toBe('42501');
  });

  it('edit mode for one bill does not open another bill', async () => {
    const { changes } = saleEdit();
    const err = await failure(applyAs(db, users.alphaAdmin, { ...changes, edit: { kind: 'sale', id: 'sale_1' } }));
    expect(err.message).toMatch(/Only lines of the bill being edited/);
  });

  it('Admin edit saves lines, stock, payments and the audit row; the invoice number stays', async () => {
    const { next, changes, removedStock, added } = saleEdit();
    await applyAs(db, users.alphaAdmin, { ...changes, edit: { kind: 'sale', id: 'sale_3' } });
    const [sale] = await one<{ invoice_number: string; sale_date: string; amount_received: string }>(
      users.alphaAdmin, `select invoice_number, sale_date::text, amount_received::text from public.jwms_sales where id = 'sale_3'`);
    expect(sale.invoice_number).toBe('SJ-2026-1003');
    expect(sale.sale_date).toBe('2026-01-20');
    expect(Number(sale.amount_received)).toBe(1000);
    const stock = await one<{ id: string; status: string }>(users.alphaAdmin,
      `select id, status from public.jwms_stock_items where id = any($1) order by id`, [[removedStock, added.id]]);
    expect(Object.fromEntries(stock.map((s) => [s.id, s.status]))).toEqual({ [removedStock]: 'Available', [added.id]: 'Sold' });
    expect((await one(users.alphaAdmin, `select 1 from public.jwms_sale_items where sale_id = 'sale_3'`)).length).toBe(2);
    expect((await one(users.alphaAdmin, `select 1 from public.jwms_payments where reference_id = 'sale_3'`)).length).toBe(1);
    const audit = await one<{ action: string; user_name: string }>(users.alphaAdmin,
      `select action, user_name from public.jwms_audit_logs where entity_id = 'sale_3'`);
    expect(audit).toHaveLength(1);
    expect(audit[0].action).toBe('edit');
    expect(audit[0].user_name).not.toBe('Admin'); // stamped by the server from the login
    state = next;
  });

  it('after the edit, the old Sold → Available rule is back for everyone', async () => {
    const sold = state.stock_items.find((s) => s.status === 'Sold' && s.sale_id === 'sale_3')!;
    const err = await failure(applyAs(db, users.alphaAdmin, {
      upserts: { stock_items: [{ ...sold, status: 'Available', sale_id: null, sale_item_id: null }] }, deletes: {},
    }));
    expect(err.message).toMatch(/only come back to stock through a sales return/);
  });

  it('a purchase edit removes an unsold unit and updates cost; Purchase role is refused', async () => {
    const p = state.purchases.find((x) => x.id === 'pur_1')!;
    const unit = state.stock_items.find((s) => s.purchase_id === 'pur_1' && s.status === 'Available' && !state.sale_items.some((i) => i.stock_item_id === s.id))!;
    const items = state.purchase_items.filter((i) => i.purchase_id === 'pur_1').map((i) => ({
      product_id: i.product_id, quantity: i.quantity, rate_per_gram: i.rate_per_gram + 10, making_charges: i.making_charges,
      discount: i.discount, gst_rate: i.gst_rate, serial_numbers: [...i.serial_numbers],
    }));
    const line = items.find((l) => l.serial_numbers.includes(unit.serial_number))!;
    line.serial_numbers = line.serial_numbers.filter((s) => s !== unit.serial_number);
    line.quantity -= 1;
    const r = planPurchaseEdit(state, 'pur_1', {
      supplier_id: p.supplier_id, supplier_invoice_number: p.supplier_invoice_number, purchase_date: p.purchase_date,
      tax_mode: p.tax_mode, gst_rate: p.gst_rate, payment_mode: p.payment_mode, amount_paid: p.amount_paid, notes: p.notes,
      confirmImmediately: true, items: items.filter((l) => l.quantity > 0),
    }, 'Admin', NOW);
    if (!r.ok) throw new Error(r.error);
    const next = applyPurchaseEdit(state, r.plan);
    const changes = diffDatabase(state, next);
    const denied = await failure(applyAs(db, users.alphaPurchase, { ...changes, edit: { kind: 'purchase', id: 'pur_1' } }));
    expect(denied.code).toBe('42501');
    await applyAs(db, users.alphaAdmin, { ...changes, edit: { kind: 'purchase', id: 'pur_1' } });
    expect((await one(users.alphaAdmin, `select 1 from public.jwms_stock_items where id = $1`, [unit.id])).length).toBe(0);
    const [row] = await one<{ grand_total: string }>(users.alphaAdmin, `select grand_total::text from public.jwms_purchases where id = 'pur_1'`);
    expect(Number(row.grand_total)).toBeCloseTo(r.plan.purchase.grand_total, 2);
    state = next;
  });

  it('a stock row of another purchase cannot be deleted in a purchase edit', async () => {
    const other = state.stock_items.find((s) => s.purchase_id === 'pur_2' && s.status === 'Available')!;
    const err = await failure(applyAs(db, users.alphaAdmin, {
      upserts: {}, deletes: { stock_items: [other.id] }, edit: { kind: 'purchase', id: 'pur_1' },
    }));
    expect(err.message).toMatch(/Only lines of the bill being edited/);
  });
});

describe('audit log and attachments', () => {
  it('only Admin reads the audit log; nobody can change it', async () => {
    expect((await one(users.alphaAdmin, 'select 1 from public.jwms_audit_logs')).length).toBeGreaterThan(0);
    const err = await failure(one(users.alphaManager, 'select 1 from public.jwms_audit_logs'));
    expect(err.message).toMatch(/permission denied|42501|cannot/i);
    const log = (await one<{ id: string }>(users.alphaAdmin, 'select id from public.jwms_audit_logs limit 1'))[0];
    const del = await failure(applyAs(db, users.alphaAdmin, { upserts: {}, deletes: { audit_logs: [log.id] } }));
    expect(del.message).toMatch(/cannot be deleted/);
  });

  it('attachments: add, replace and remove are audited; Purchase role cannot touch a sales bill', async () => {
    const img = 'data:image/jpeg;base64,' + 'A'.repeat(400);
    await as(db, users.alphaSales, (tx) => tx.query(`select public.jwms_save_invoice_attachment('sale', 'sale_1', $1, 'image/jpeg', 10, 10)`, [img]));
    await as(db, users.alphaSales, (tx) => tx.query(`select public.jwms_save_invoice_attachment('sale', 'sale_1', $1, 'image/jpeg', 10, 10)`, [img]));
    const denied = await failure(as(db, users.alphaPurchase, (tx) => tx.query(`select public.jwms_delete_invoice_attachment('sale', 'sale_1')`)));
    expect(denied.code).toBe('42501');
    expect((await one(users.alphaSales, `select 1 from public.jwms_invoice_attachments where owner_id = 'sale_1'`)).length).toBe(1);
    await as(db, users.alphaAdmin, (tx) => tx.query(`select public.jwms_delete_invoice_attachment('sale', 'sale_1')`));
    const logs = await one<{ summary: string }>(users.alphaAdmin,
      `select summary from public.jwms_audit_logs where entity_id = 'sale_1' and action = 'attachment' order by created_at, summary`);
    expect(logs.map((l) => l.summary).sort()).toEqual(['Attachment added', 'Attachment removed', 'Attachment replaced']);
    const big = await failure(as(db, users.alphaAdmin, (tx) =>
      tx.query(`select public.jwms_save_invoice_attachment('sale', 'sale_1', $1, 'image/jpeg', 10, 10)`, ['x'.repeat(600001)])));
    expect(big.message).toMatch(/too large/);
  });
});

describe('clear data and start fresh', () => {
  const clear = (who: { email: string }, products = false) =>
    as(db, who, (tx) => tx.query('select public.jwms_clear_transactions(false, $1, false, true)', [products]));

  it('only an Admin can clear', async () => {
    expect((await failure(clear(users.alphaManager))).code).toBe('42501');
  });

  it('removes bills, stock and logs; keeps customers, users, suppliers and products; restarts numbers', async () => {
    const n = async (t: string) => Number((await one<{ n: number }>(users.alphaAdmin, `select count(*) n from public.jwms_${t}`))[0].n);
    const keep = { customers: await n('customers'), users: await n('users'), suppliers: await n('suppliers'), products: await n('products') };
    expect(await n('sales')).toBeGreaterThan(0);
    await clear(users.alphaAdmin);
    for (const t of ['sales', 'sale_items', 'payments', 'purchases', 'purchase_items', 'stock_items', 'stock_movements', 'audit_logs', 'invoice_attachments']) {
      expect(await n(t), t).toBe(0);
    }
    expect({ customers: await n('customers'), users: await n('users'), suppliers: await n('suppliers'), products: await n('products') }).toEqual(keep);
    const [s] = await one<{ next_invoice_number: number; next_purchase_seq: number }>(users.alphaAdmin,
      'select next_invoice_number, next_purchase_seq from public.jwms_shop_settings');
    expect(s).toEqual({ next_invoice_number: 1001, next_purchase_seq: 1 });
    // The reset switch that relaxes the bill guards is off again afterwards.
    expect((await one(users.alphaAdmin, `select current_setting('jwms.allow_reset', true) v`))).toEqual([{ v: '' }]);
  });
});

describe('add a missing item from the sales bill', () => {
  const quickAdd = (who: { email: string }, ref = 'QUICK-ADD', productChange?: Record<string, unknown>) => {
    const p0 = state.products[0];
    const product = productChange ? { ...p0, ...productChange } : { ...p0, id: 'prod_qa_1', sku_code: 'QA-SKU-1', name: 'Quick add coin' };
    const stock = { ...state.stock_items[0], id: 'STK-QA-1', product_id: product.id, serial_number: 'QA-SERIAL-1', status: 'Available', purchase_id: null, supplier_id: null, sale_id: null, sale_item_id: null };
    const move = { ...state.stock_movements[0], id: 'mov_qa_1', stock_item_id: stock.id, movement_type: 'IMPORT', reference_type: 'IMPORT', reference_id: stock.id, reference_number: ref };
    return applyAs(db, who, { upserts: { products: [product], stock_items: [stock], stock_movements: [move] }, deletes: {} });
  };

  it('a Sales user cannot import stock outside the quick add', async () => {
    expect((await failure(quickAdd(users.alphaSales, 'IMPORT-1'))).message).toMatch(/cannot (add stock|record purchases or stock imports)/);
  });

  it('a Sales user cannot change an existing product', async () => {
    expect((await failure(quickAdd(users.alphaSales, 'QUICK-ADD', { name: 'Renamed' }))).message).toMatch(/not change existing/);
  });

  it('a Sales user can add a new product and a stock unit from the bill', async () => {
    await quickAdd(users.alphaSales);
    const rows = await one<{ n: number }>(users.alphaAdmin, `select count(*) n from public.jwms_stock_items where id = 'STK-QA-1'`);
    expect(Number(rows[0].n)).toBe(1);
  });
});
