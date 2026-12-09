import { describe, expect, it } from 'vitest';
import { createSeedDatabase } from '../../src/data/seedData';
import {
  applyPurchaseEdit,
  applySaleEdit,
  planPurchaseEdit,
  planSaleEdit,
  purchaseEditBlocker,
  saleEditBlocker,
  SaleEditInput,
} from '../../src/lib/billEdit';
import { remainingForLastRow, splitDifference } from '../../src/lib/payments';
import { allowedSections, can, canOpen, canReadTable } from '../../src/lib/permissions';
import type { SavePurchaseInput } from '../../src/context/StoreContext';
import type { DatabaseState } from '../../src/types/database';
import { URD_MODE } from '../../src/types/database';

const NOW = '2026-12-08T10:00:00.000Z';

/** Builds the edit form input of a saved sale exactly as it is (no change). */
function saleInput(db: DatabaseState, saleId: string): SaleEditInput {
  const s = db.sales.find((x) => x.id === saleId)!;
  return {
    sale_date: s.sale_date, customer_id: s.customer_id, customer_name: s.customer_name, customer_mobile: s.customer_mobile,
    customer_gstin: s.customer_gstin || '', customer_pan: s.customer_pan || '', customer_address: s.customer_address || '',
    tax_mode: s.tax_mode, gst_rate: s.gst_rate, notes: s.notes,
    items: db.sale_items.filter((i) => i.sale_id === saleId).map((i) => ({
      stock_item_id: i.stock_item_id, rate_per_gram: i.rate_per_gram, making_charges: i.making_charges, discount: i.discount, gst_rate: i.gst_rate,
    })),
    payments: db.payments.filter((p) => p.reference_type === 'sale' && p.reference_id === saleId).map((p) => ({
      existing_id: p.id, mode: p.mode, amount: p.amount, reference_no: p.reference_no,
    })),
  };
}

function purchaseInput(db: DatabaseState, purchaseId: string): SavePurchaseInput {
  const p = db.purchases.find((x) => x.id === purchaseId)!;
  return {
    id: p.id, supplier_id: p.supplier_id, supplier_invoice_number: p.supplier_invoice_number, purchase_date: p.purchase_date,
    tax_mode: p.tax_mode, gst_rate: p.gst_rate, payment_mode: p.payment_mode, amount_paid: p.amount_paid, notes: p.notes,
    confirmImmediately: true,
    items: db.purchase_items.filter((i) => i.purchase_id === purchaseId).map((i) => ({
      product_id: i.product_id, quantity: i.quantity, rate_per_gram: i.rate_per_gram, making_charges: i.making_charges,
      discount: i.discount, gst_rate: i.gst_rate, serial_numbers: [...i.serial_numbers],
    })),
  };
}

describe('sales bill edit', () => {
  it('saving with no change keeps every row and the invoice number', () => {
    const db = createSeedDatabase();
    const r = planSaleEdit(db, 'sale_3', saleInput(db, 'sale_3'), 'Admin', NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.sale.invoice_number).toBe('SJ-2026-1003');
    expect(r.plan.removedItemIds).toEqual([]);
    expect(r.plan.removedPaymentIds).toEqual([]);
    expect(r.plan.stockUpdates).toEqual([]);
    expect(r.plan.sale.grand_total).toBeCloseTo(db.sales.find((s) => s.id === 'sale_3')!.grand_total, 2);
  });

  it('removing a coin puts it back to Available and adding one marks it Sold', () => {
    const db = createSeedDatabase();
    const input = saleInput(db, 'sale_3');
    const removed = input.items[1].stock_item_id;
    const added = db.stock_items.find((s) => s.status === 'Available')!;
    input.items = [input.items[0], { stock_item_id: added.id, rate_per_gram: 7000, making_charges: 0, discount: 0, gst_rate: 3 }];
    input.payments = [{ mode: 'Cash', amount: 1000 }];
    const r = planSaleEdit(db, 'sale_3', input, 'Admin', NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const next = applySaleEdit(db, r.plan);
    expect(next.stock_items.find((s) => s.id === removed)).toMatchObject({ status: 'Available', sale_id: null });
    expect(next.stock_items.find((s) => s.id === added.id)).toMatchObject({ status: 'Sold', sale_id: 'sale_3' });
    expect(r.plan.movements.map((m) => m.movement_type).sort()).toEqual(['ADJUSTMENT', 'SALE']);
    // totals recalculated from the new lines, GST included
    const items = next.sale_items.filter((i) => i.sale_id === 'sale_3');
    expect(items).toHaveLength(2);
    const sale = next.sales.find((s) => s.id === 'sale_3')!;
    expect(sale.taxable_amount).toBeCloseTo(items.reduce((t, i) => t + i.taxable_amount, 0), 2);
    expect(sale.balance_due).toBeCloseTo(sale.grand_total - 1000, 2);
    expect(sale.payment_status).toBe('partial');
    expect(next.payments.filter((p) => p.reference_id === 'sale_3')).toHaveLength(1);
    expect(next.audit_logs[0]).toMatchObject({ entity_type: 'sale', action: 'edit', entity_number: 'SJ-2026-1003' });
    expect(next.audit_logs[0].changes.length).toBeGreaterThan(0);
  });

  it('refuses a coin that is sold on another bill, and payments over the total', () => {
    const db = createSeedDatabase();
    const other = db.sale_items.find((i) => i.sale_id === 'sale_1')!;
    const input = saleInput(db, 'sale_3');
    input.items.push({ stock_item_id: other.stock_item_id, rate_per_gram: 1, making_charges: 0, discount: 0, gst_rate: 3 });
    expect(planSaleEdit(db, 'sale_3', input, 'Admin', NOW).ok).toBe(false);
    const over = saleInput(db, 'sale_3');
    over.payments = [{ mode: 'Cash', amount: 999999 }];
    expect(planSaleEdit(db, 'sale_3', over, 'Admin', NOW)).toMatchObject({ ok: false });
  });

  it('changes only the date, never the invoice number', () => {
    const db = createSeedDatabase();
    const input = saleInput(db, 'sale_1');
    input.sale_date = '2026-01-15';
    const r = planSaleEdit(db, 'sale_1', input, 'Admin', NOW);
    expect(r.ok && r.plan.sale.sale_date).toBe('2026-01-15');
    expect(r.ok && r.plan.sale.invoice_number).toBe('SJ-2026-1001');
    expect(r.ok && r.plan.audit.changes.find((c) => c.field === 'Date')).toBeTruthy();
  });

  it('re-allocates URD when its amount changes and frees what the bill used before', () => {
    const db = createSeedDatabase();
    const input = saleInput(db, 'sale_1'); // customer cust_1 has URD bill of 25,200
    input.payments = [{ mode: URD_MODE, amount: 20000 }, { mode: 'UPI', amount: 5000 }];
    const r1 = planSaleEdit(db, 'sale_1', input, 'Admin', NOW);
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    const db2 = applySaleEdit(db, r1.plan);
    expect(db2.urd_adjustments.filter((a) => a.sale_id === 'sale_1').reduce((s, a) => s + a.amount, 0)).toBe(20000);
    // Editing again to 25,000 works only because this bill's own 20,000 is freed first.
    const again = saleInput(db2, 'sale_1');
    again.payments = [{ mode: URD_MODE, amount: 25000 }];
    const r2 = planSaleEdit(db2, 'sale_1', again, 'Admin', NOW);
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    const db3 = applySaleEdit(db2, r2.plan);
    expect(db3.urd_adjustments.filter((a) => a.sale_id === 'sale_1').reduce((s, a) => s + a.amount, 0)).toBe(25000);
    // More than the customer's URD is refused.
    again.payments = [{ mode: URD_MODE, amount: 30000 }];
    expect(planSaleEdit(db2, 'sale_1', again, 'Admin', NOW).ok).toBe(false);
  });

  it('a bill with returned items can only be viewed', () => {
    const db = createSeedDatabase();
    db.returns = [{ id: 'r1', sale_id: 'sale_1' } as DatabaseState['returns'][number]];
    expect(saleEditBlocker(db, 'sale_1')).toMatch(/viewed/);
    expect(planSaleEdit(db, 'sale_1', saleInput(db, 'sale_1'), 'Admin', NOW).ok).toBe(false);
  });
});

describe('purchase edit', () => {
  it('cost changes update the stock purchase price and totals', () => {
    const db = createSeedDatabase();
    const input = purchaseInput(db, 'pur_2');
    input.items[0].rate_per_gram += 100;
    const r = planPurchaseEdit(db, 'pur_2', input, 'Admin', NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const next = applyPurchaseEdit(db, r.plan);
    const line = next.purchase_items.find((i) => i.id === r.plan.items[0].id)!;
    const unit = next.stock_items.find((s) => s.serial_number === line.serial_numbers[0])!;
    expect(unit.purchase_price).toBe(line.unit_cost);
    expect(next.purchases.find((p) => p.id === 'pur_2')!.grand_total).toBeGreaterThan(db.purchases.find((p) => p.id === 'pur_2')!.grand_total);
    expect(next.audit_logs[0]).toMatchObject({ entity_type: 'purchase', action: 'edit' });
  });

  it('removing an unsold unit deletes it from stock; a sold unit cannot be removed', () => {
    const db = createSeedDatabase();
    const units = db.stock_items.filter((s) => s.purchase_id === 'pur_1');
    const sold = units.find((s) => s.status === 'Sold')!;
    const available = units.find((s) => s.status === 'Available')!;

    const dropAvailable = purchaseInput(db, 'pur_1');
    const lineA = dropAvailable.items.find((l) => l.serial_numbers.includes(available.serial_number) && l.quantity > 1)
      ?? dropAvailable.items.find((l) => l.serial_numbers.includes(available.serial_number))!;
    if (lineA.quantity > 1) {
      lineA.serial_numbers = lineA.serial_numbers.filter((s) => s !== available.serial_number);
      lineA.quantity -= 1;
      const r = planPurchaseEdit(db, 'pur_1', dropAvailable, 'Admin', NOW);
      expect(r.ok).toBe(true);
      if (r.ok) {
        const next = applyPurchaseEdit(db, r.plan);
        expect(next.stock_items.some((s) => s.id === available.id)).toBe(false);
        expect(next.stock_movements.some((m) => m.stock_item_id === available.id)).toBe(false);
      }
    }

    const dropSold = purchaseInput(db, 'pur_1');
    const lineS = dropSold.items.find((l) => l.serial_numbers.includes(sold.serial_number))!;
    lineS.serial_numbers = lineS.serial_numbers.filter((s) => s !== sold.serial_number);
    lineS.quantity -= 1;
    if (lineS.quantity === 0) dropSold.items = dropSold.items.filter((l) => l !== lineS);
    const r2 = planPurchaseEdit(db, 'pur_1', dropSold, 'Admin', NOW);
    expect(r2.ok).toBe(false);
    expect(!r2.ok && r2.error).toMatch(sold.serial_number);
  });

  it('new serials become Available stock and serial count must match quantity', () => {
    const db = createSeedDatabase();
    const input = purchaseInput(db, 'pur_2');
    input.items[0].quantity += 1;
    expect(planPurchaseEdit(db, 'pur_2', input, 'Admin', NOW).ok).toBe(false);
    input.items[0].serial_numbers.push('NEW-SERIAL-0001');
    const r = planPurchaseEdit(db, 'pur_2', input, 'Admin', NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.newStock).toHaveLength(1);
    expect(r.plan.newStock[0]).toMatchObject({ serial_number: 'NEW-SERIAL-0001', status: 'Available', purchase_id: 'pur_2' });
    expect(r.plan.nextStockSeq).toBe(db.next_stock_seq + 1);
  });

  it('reversed and draft purchases are not edited here', () => {
    const db = createSeedDatabase();
    db.purchases = db.purchases.map((p) => (p.id === 'pur_2' ? { ...p, status: 'reversed' } : p));
    expect(purchaseEditBlocker(db, 'pur_2')).toMatch(/reversed/);
    expect(purchaseEditBlocker(db, 'pur_1')).toBeNull();
  });
});

describe('split payment balance', () => {
  it('last row shows what is left, never below zero', () => {
    expect(remainingForLastRow(10000, [3000, 2500.5])).toBe(4499.5);
    expect(remainingForLastRow(10000, [12000])).toBe(0);
    expect(remainingForLastRow(10000, [NaN, -5])).toBe(10000);
  });
  it('difference is positive when short, negative when over', () => {
    expect(splitDifference(10000, [4000, 6000])).toBe(0);
    expect(splitDifference(10000, [4000, 5000])).toBe(1000);
    expect(splitDifference(10000, [4000, 7000])).toBe(-1000);
  });
});

describe('edit and audit permissions', () => {
  it('only Admin can edit bills and read the audit log', () => {
    expect(can('admin', 'bill.edit')).toBe(true);
    expect(can('admin', 'audit.view')).toBe(true);
    for (const role of ['manager', 'sales', 'purchase'] as const) {
      expect(can(role, 'bill.edit'), role).toBe(false);
      expect(can(role, 'audit.view'), role).toBe(false);
      expect(canOpen(role, 'audit'), role).toBe(false);
      expect(canReadTable(role, 'audit_logs'), role).toBe(false);
      expect(canReadTable(role, 'invoice_attachments'), role).toBe(true);
    }
    expect(allowedSections('admin')).toContain('audit');
  });
});
