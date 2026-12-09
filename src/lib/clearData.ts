import { DatabaseState } from '../types/database';

/**
 * "Clear data and start fresh" (Admin only).
 *
 * Always cleared: sales bills, returns, purchases, URD bills, payments, stock units
 * with their movements and store transfers, and the audit log (bill / stock-unit
 * photos are removed by the caller, they are stored separately).
 * Always kept: customers, users, shop settings, stores, serial rules and counters.
 * The options decide the rest. The same rules run in the database
 * (jwms_clear_transactions in supabase/schema.sql) for Online Mode.
 */
export interface ClearDataOptions {
  clearSuppliers: boolean;
  clearProducts: boolean;
  clearRates: boolean;
  /** Invoice back to 1001; purchase, return and URD numbers back to 1; stock ids back to STK-1001. */
  restartNumbers: boolean;
}

export const DEFAULT_CLEAR_OPTIONS: ClearDataOptions = {
  clearSuppliers: false,
  clearProducts: false,
  clearRates: false,
  restartNumbers: true,
};

/** The word the Admin types to confirm. */
export const CLEAR_CONFIRM_WORD = 'CLEAR';

export function clearTransactions(db: DatabaseState, o: ClearDataOptions, now = new Date().toISOString()): DatabaseState {
  return {
    ...db,
    sales: [],
    sale_items: [],
    returns: [],
    purchases: [],
    purchase_items: [],
    payments: [],
    urd_bills: [],
    urd_bill_items: [],
    urd_adjustments: [],
    stock_items: [],
    stock_movements: [],
    store_transfers: [],
    audit_logs: [],
    suppliers: o.clearSuppliers ? [] : db.suppliers,
    products: o.clearProducts ? [] : db.products,
    metal_rates: o.clearRates ? [] : db.metal_rates,
    shop_settings: o.restartNumbers ? { ...db.shop_settings, next_invoice_number: 1001, updated_at: now } : db.shop_settings,
    next_stock_seq: o.restartNumbers ? 1001 : db.next_stock_seq,
    next_purchase_seq: o.restartNumbers ? 1 : db.next_purchase_seq,
    next_return_seq: o.restartNumbers ? 1 : db.next_return_seq,
    next_urd_seq: o.restartNumbers ? 1 : db.next_urd_seq,
  };
}
