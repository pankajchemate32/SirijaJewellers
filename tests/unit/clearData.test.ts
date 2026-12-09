import { describe, expect, it } from 'vitest';
import { createSeedDatabase } from '../../src/data/seedData';
import { clearTransactions, DEFAULT_CLEAR_OPTIONS } from '../../src/lib/clearData';

describe('clear data and start fresh', () => {
  it('with the default options: bills, stock and logs go; customers, users, suppliers, products and rates stay', () => {
    const db = createSeedDatabase();
    const next = clearTransactions(db, DEFAULT_CLEAR_OPTIONS);
    for (const t of ['sales', 'sale_items', 'payments', 'purchases', 'purchase_items', 'stock_items', 'stock_movements', 'urd_bills', 'returns', 'audit_logs'] as const) {
      expect(next[t], t).toEqual([]);
    }
    expect(next.customers).toBe(db.customers);
    expect(next.users).toBe(db.users);
    expect(next.suppliers).toBe(db.suppliers);
    expect(next.products).toBe(db.products);
    expect(next.metal_rates).toBe(db.metal_rates);
    expect(next.stores).toBe(db.stores);
    expect(next.shop_settings.next_invoice_number).toBe(1001);
    expect([next.next_purchase_seq, next.next_urd_seq, next.next_return_seq, next.next_stock_seq]).toEqual([1, 1, 1, 1001]);
  });
  it('options clear suppliers, products and rates, or keep numbering', () => {
    const db = createSeedDatabase();
    const next = clearTransactions(db, { clearSuppliers: true, clearProducts: true, clearRates: true, restartNumbers: false });
    expect([next.suppliers, next.products, next.metal_rates]).toEqual([[], [], []]);
    expect(next.shop_settings.next_invoice_number).toBe(db.shop_settings.next_invoice_number);
    expect(next.customers).toBe(db.customers);
  });
});
