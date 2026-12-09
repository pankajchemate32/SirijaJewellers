import type { CreateSaleInput, SavePurchaseInput, SplitPaymentInput } from '../context/StoreContext';
import {
  AuditLog,
  Customer,
  DatabaseState,
  Payment,
  Purchase,
  PurchaseItem,
  Sale,
  SaleItem,
  StockItem,
  StockMovement,
  UrdAdjustment,
  URD_MODE,
} from '../types/database';
import { calculateTaxBreakdown, createId, resolveTaxIds, round2 } from '../utils/format';
import { describePayments, diffFields, diffPurchaseLines, diffSaleLines, makeAuditLog } from './audit';
import { allocateUrd } from './urd';

/**
 * Admin edit of a saved sales bill or completed purchase.
 *
 * These functions only WORK OUT the change (pure, so they are unit tested);
 * StoreContext applies the result in one save. The database allows that save
 * only for an Admin, and only for the rows of the one bill being edited.
 */

export interface EditPaymentInput extends SplitPaymentInput {
  /** Id of the saved payment this row came from; it is kept as it is when unchanged. */
  existing_id?: string;
}

export interface SaleEditInput extends Omit<CreateSaleInput, 'payments'> {
  payments: EditPaymentInput[];
}

export interface SaleEditPlan {
  sale: Sale;
  newCustomer: Customer | null;
  updatedCustomer: Customer | null;
  /** The bill's lines after the edit (kept lines keep their id). */
  items: SaleItem[];
  removedItemIds: string[];
  payments: Payment[]; // the bill's payments after the edit
  removedPaymentIds: string[];
  urdAdjustments: UrdAdjustment[]; // this bill's URD use after the edit
  removedAdjustmentIds: string[];
  stockUpdates: StockItem[];
  movements: StockMovement[];
  audit: AuditLog;
}

type Result<T> = { ok: true; plan: T } | { ok: false; error: string };

/** Why a sales bill cannot be edited, or null when it can. */
export function saleEditBlocker(db: DatabaseState, saleId: string): string | null {
  const sale = db.sales.find((s) => s.id === saleId);
  if (!sale) return 'Invoice not found.';
  if (sale.status !== 'completed' || db.returns.some((r) => r.sale_id === saleId)) {
    return 'This invoice has returned items, so it can only be viewed.';
  }
  return null;
}

export function planSaleEdit(
  db: DatabaseState,
  saleId: string,
  input: SaleEditInput,
  actor: string,
  now = new Date().toISOString()
): Result<SaleEditPlan> {
  const blocker = saleEditBlocker(db, saleId);
  if (blocker) return { ok: false, error: blocker };
  const old = db.sales.find((s) => s.id === saleId)!;
  const oldItems = db.sale_items.filter((i) => i.sale_id === saleId);
  const oldItemByStock = new Map(oldItems.map((i) => [i.stock_item_id, i]));
  if (!input.items.length) return { ok: false, error: 'An invoice needs at least one coin or bar.' };

  // Every coin must be on this bill already, or Available.
  const seen = new Set<string>();
  for (const line of input.items) {
    if (seen.has(line.stock_item_id)) return { ok: false, error: 'The same serial number cannot be billed twice in one invoice.' };
    seen.add(line.stock_item_id);
    const stock = db.stock_items.find((s) => s.id === line.stock_item_id);
    if (!stock) return { ok: false, error: 'Selected stock item could not be found.' };
    const onThisBill = oldItemByStock.has(stock.id) && stock.status === 'Sold' && stock.sale_id === saleId;
    if (!onThisBill && stock.status !== 'Available') {
      return { ok: false, error: `Serial "${stock.serial_number}" is ${stock.status} and cannot be added to this invoice.` };
    }
  }

  // Customer (same rules as a new bill).
  const taxIds = resolveTaxIds(input.customer_gstin, input.customer_pan);
  if (taxIds.error) return { ok: false, error: `Customer ${taxIds.error}` };
  const customerAddress = input.customer_address.trim();
  const customerMobile = input.customer_mobile.trim();
  const existingCustomer = input.customer_id ? db.customers.find((c) => c.id === input.customer_id) || null : null;
  if (input.customer_id && !existingCustomer) return { ok: false, error: 'Selected customer could not be found.' };
  const savingNew = !existingCustomer && !!input.save_new_customer;
  const isWalkIn = !existingCustomer && !savingNew;
  const customerName = input.customer_name.trim() || (isWalkIn ? 'Walk-in Customer' : '');
  let customerId: string | null = existingCustomer?.id ?? null;
  let newCustomer: Customer | null = null;
  let updatedCustomer: Customer | null = null;
  if (savingNew) {
    if (!customerName || !customerMobile || !customerAddress) {
      return { ok: false, error: 'To save a new customer, enter name, mobile and address (or untick Save for a one-off bill).' };
    }
    newCustomer = {
      id: createId('cust'), name: customerName, mobile: customerMobile, address: customerAddress,
      gstin: taxIds.gstin, pan: taxIds.pan, created_at: now, updated_at: now,
    };
    customerId = newCustomer.id;
  } else if (existingCustomer) {
    if (!customerName) return { ok: false, error: 'Enter customer name.' };
    if (existingCustomer.address !== customerAddress || existingCustomer.gstin !== taxIds.gstin || (existingCustomer.pan || '') !== taxIds.pan) {
      updatedCustomer = { ...existingCustomer, address: customerAddress, gstin: taxIds.gstin, pan: taxIds.pan, updated_at: now };
    }
  }

  // Lines and totals.
  let subtotal = 0;
  let discountTotal = 0;
  let taxableTotal = 0;
  const items: SaleItem[] = [];
  for (const line of input.items) {
    const stock = db.stock_items.find((s) => s.id === line.stock_item_id)!;
    const product = db.products.find((p) => p.id === stock.product_id);
    const prev = oldItemByStock.get(stock.id);
    const weight = prev?.weight_grams ?? product?.weight_grams ?? 0;
    const gross = round2(weight * line.rate_per_gram + (line.making_charges || 0));
    const disc = Math.max(0, round2(line.discount || 0));
    const taxable = Math.max(0, round2(gross - disc));
    const gst = round2((taxable * line.gst_rate) / 100);
    subtotal = round2(subtotal + gross);
    discountTotal = round2(discountTotal + disc);
    taxableTotal = round2(taxableTotal + taxable);
    const values = {
      rate_per_gram: round2(line.rate_per_gram),
      making_charges: round2(line.making_charges || 0),
      discount: disc,
      taxable_amount: taxable,
      gst_rate: line.gst_rate,
      gst_amount: gst,
      line_total: round2(taxable + gst),
    };
    if (prev) {
      const same = (Object.keys(values) as (keyof typeof values)[]).every((k) => prev[k] === values[k]);
      items.push(same ? prev : { ...prev, ...values });
    } else {
      if (!product) return { ok: false, error: `Product of serial "${stock.serial_number}" not found.` };
      items.push({
        id: createId('si'), sale_id: saleId, product_id: product.id, stock_item_id: stock.id,
        serial_number: stock.serial_number, product_name: product.name, sku_code: product.sku_code,
        metal: product.metal, purity: product.purity, weight_grams: product.weight_grams, hsn_code: product.hsn_code,
        ...values, purchase_cost_snapshot: stock.purchase_price, returned: false, created_at: now,
      });
    }
  }
  const tax = calculateTaxBreakdown(taxableTotal, input.gst_rate, input.tax_mode);

  // Payments: unchanged rows are kept; URD use is re-done when its amount or the customer changes.
  const oldPayments = db.payments.filter((p) => p.reference_type === 'sale' && p.reference_id === saleId);
  const oldAdjustments = db.urd_adjustments.filter((a) => a.sale_id === saleId);
  const rows = input.payments.filter((p) => p.amount > 0).map((p) => ({ ...p, amount: round2(p.amount) }));
  const urdTotal = round2(rows.filter((p) => p.mode === URD_MODE).reduce((s, p) => s + p.amount, 0));
  const oldUrd = oldPayments.filter((p) => p.mode === URD_MODE);
  const oldUrdTotal = round2(oldUrd.reduce((s, p) => s + p.amount, 0));
  const keepUrd = urdTotal === oldUrdTotal && customerId === old.customer_id;

  const payments: Payment[] = [];
  const keptIds = new Set<string>();
  const newPayment = (mode: Payment['mode'], amount: number, ref = '', notes = ''): Payment => ({
    id: createId('pay'), reference_type: 'sale', reference_id: saleId, party_id: customerId, party_name: customerName,
    payment_date: input.sale_date || old.sale_date, mode, amount, reference_no: ref.trim(),
    notes: notes.trim() || `Invoice ${old.invoice_number}`, created_by: actor, created_at: now,
  });
  for (const row of rows.filter((p) => p.mode !== URD_MODE)) {
    const prev = row.existing_id ? oldPayments.find((p) => p.id === row.existing_id) : undefined;
    if (prev && prev.mode === row.mode && round2(prev.amount) === row.amount && (prev.reference_no || '') === (row.reference_no || '').trim()) {
      payments.push(prev);
      keptIds.add(prev.id);
    } else {
      payments.push(newPayment(row.mode, row.amount, row.reference_no, row.notes));
    }
  }
  let urdAdjustments: UrdAdjustment[] = [];
  if (keepUrd) {
    for (const p of oldUrd) {
      payments.unshift(p);
      keptIds.add(p.id);
    }
    urdAdjustments = oldAdjustments;
  } else if (urdTotal > 0) {
    if (!existingCustomer) return { ok: false, error: 'URD (Old Gold) can only be used for a saved customer who has URD bills.' };
    // The URD this bill used before is free again for the new amount.
    const others = db.urd_adjustments.filter((a) => a.sale_id !== saleId);
    const alloc = allocateUrd(existingCustomer.id, urdTotal, db.urd_bills, others);
    if (!alloc.ok) return { ok: false, error: alloc.error };
    const urdPayment = newPayment(URD_MODE, urdTotal, '', 'URD (old gold) adjusted');
    payments.unshift(urdPayment);
    urdAdjustments = alloc.allocations.map((a) => ({
      id: createId('urda'), urd_bill_id: a.urd_bill_id, sale_id: saleId, payment_id: urdPayment.id,
      customer_id: existingCustomer.id, amount: a.amount, created_by: actor, created_at: now,
    }));
  }
  const received = round2(payments.reduce((s, p) => s + p.amount, 0));
  if (received > round2(tax.grandTotal + 0.05)) {
    return { ok: false, error: 'Total received payment exceeds the invoice Grand Total.' };
  }
  const balance = round2(Math.max(0, tax.grandTotal - received));

  const sale: Sale = {
    ...old,
    sale_date: input.sale_date || old.sale_date,
    customer_id: customerId,
    customer_name: customerName,
    customer_mobile: customerMobile,
    customer_gstin: taxIds.gstin,
    customer_pan: taxIds.pan,
    customer_address: customerAddress,
    is_walk_in: isWalkIn,
    tax_mode: input.tax_mode,
    gst_rate: input.gst_rate,
    subtotal,
    discount_total: discountTotal,
    taxable_amount: taxableTotal,
    cgst_amount: tax.cgst,
    sgst_amount: tax.sgst,
    igst_amount: tax.igst,
    gst_total: tax.gstTotal,
    grand_total: tax.grandTotal,
    amount_received: received,
    balance_due: balance,
    payment_status: balance <= 0.01 ? 'paid' : received > 0 ? 'partial' : 'unpaid',
    notes: input.notes.trim(),
    updated_at: now,
  };

  // Stock: removed coins go back to Available, added coins become Sold.
  const newStockIds = new Set(items.map((i) => i.stock_item_id));
  const stockUpdates: StockItem[] = [];
  const movements: StockMovement[] = [];
  for (const prev of oldItems) {
    if (newStockIds.has(prev.stock_item_id)) continue;
    const stock = db.stock_items.find((s) => s.id === prev.stock_item_id);
    if (!stock) continue;
    stockUpdates.push({ ...stock, status: 'Available', sale_id: null, sale_item_id: null, updated_at: now });
    movements.push({
      id: createId('mov'), stock_item_id: stock.id, product_id: stock.product_id, serial_number: stock.serial_number,
      movement_type: 'ADJUSTMENT', reference_type: 'SALE', reference_id: saleId, reference_number: old.invoice_number,
      previous_status: 'Sold', new_status: 'Available', notes: `Removed from invoice ${old.invoice_number} (edited by ${actor})`,
      created_by: actor, created_at: now,
    });
  }
  for (const item of items) {
    if (oldItemByStock.has(item.stock_item_id)) continue;
    const stock = db.stock_items.find((s) => s.id === item.stock_item_id)!;
    stockUpdates.push({ ...stock, status: 'Sold', sale_id: saleId, sale_item_id: item.id, updated_at: now });
    movements.push({
      id: createId('mov'), stock_item_id: stock.id, product_id: stock.product_id, serial_number: stock.serial_number,
      movement_type: 'SALE', reference_type: 'SALE', reference_id: saleId, reference_number: old.invoice_number,
      previous_status: 'Available', new_status: 'Sold', notes: `Added to invoice ${old.invoice_number} (edited by ${actor})`,
      created_by: actor, created_at: now,
    });
  }

  const changes = [
    ...diffFields(old, sale, [
      ['sale_date', 'Date'],
      ['customer_name', 'Customer'],
      ['customer_mobile', 'Mobile'],
      ['customer_gstin', 'GSTIN'],
      ['customer_pan', 'PAN'],
      ['customer_address', 'Address'],
      ['tax_mode', 'Tax mode'],
      ['gst_rate', 'GST %'],
      ['notes', 'Notes'],
    ]),
    ...diffSaleLines(oldItems, items),
    ...diffFields(old, sale, [
      ['taxable_amount', 'Taxable amount'],
      ['gst_total', 'GST'],
      ['grand_total', 'Grand total'],
      ['amount_received', 'Received'],
      ['balance_due', 'Balance due'],
    ]),
  ];
  const payBefore = describePayments(oldPayments);
  const payAfter = describePayments(payments);
  if (payBefore !== payAfter) changes.push({ field: 'Payments', before: payBefore, after: payAfter });

  return {
    ok: true,
    plan: {
      sale,
      newCustomer,
      updatedCustomer,
      items,
      removedItemIds: oldItems.filter((i) => !newStockIds.has(i.stock_item_id)).map((i) => i.id),
      payments,
      removedPaymentIds: oldPayments.filter((p) => !keptIds.has(p.id)).map((p) => p.id),
      urdAdjustments,
      removedAdjustmentIds: keepUrd ? [] : oldAdjustments.map((a) => a.id),
      stockUpdates,
      movements,
      audit: makeAuditLog({
        entity_type: 'sale', entity_id: saleId, entity_number: old.invoice_number, action: 'edit',
        summary: changes.length ? `${changes.length} change(s)` : 'Saved without changes', changes, user_name: actor, now,
      }),
    },
  };
}

/** Applies a sales bill edit to the in-memory database. */
export function applySaleEdit(prev: DatabaseState, plan: SaleEditPlan): DatabaseState {
  const removedItems = new Set(plan.removedItemIds);
  const removedPayments = new Set(plan.removedPaymentIds);
  const removedAdj = new Set(plan.removedAdjustmentIds);
  const itemById = new Map(plan.items.map((i) => [i.id, i]));
  const stockById = new Map(plan.stockUpdates.map((s) => [s.id, s]));
  const existingItemIds = new Set(prev.sale_items.map((i) => i.id));
  const existingPayIds = new Set(prev.payments.map((p) => p.id));
  const existingAdjIds = new Set(prev.urd_adjustments.map((a) => a.id));
  return {
    ...prev,
    customers: plan.newCustomer
      ? [plan.newCustomer, ...prev.customers]
      : plan.updatedCustomer
        ? prev.customers.map((c) => (c.id === plan.updatedCustomer!.id ? plan.updatedCustomer! : c))
        : prev.customers,
    sales: prev.sales.map((s) => (s.id === plan.sale.id ? plan.sale : s)),
    sale_items: [
      ...plan.items.filter((i) => !existingItemIds.has(i.id)),
      ...prev.sale_items.filter((i) => !removedItems.has(i.id)).map((i) => itemById.get(i.id) ?? i),
    ],
    payments: [
      ...plan.payments.filter((p) => !existingPayIds.has(p.id)),
      ...prev.payments.filter((p) => !removedPayments.has(p.id)),
    ],
    urd_adjustments: [
      ...plan.urdAdjustments.filter((a) => !existingAdjIds.has(a.id)),
      ...prev.urd_adjustments.filter((a) => !removedAdj.has(a.id)),
    ],
    stock_items: prev.stock_items.map((s) => stockById.get(s.id) ?? s),
    stock_movements: [...plan.movements, ...prev.stock_movements],
    audit_logs: [plan.audit, ...prev.audit_logs],
  };
}

// ---------------------------------------------------------------------------
// Purchases
// ---------------------------------------------------------------------------

export interface PurchaseEditPlan {
  purchase: Purchase;
  items: PurchaseItem[];
  removedItemIds: string[];
  newStock: StockItem[];
  stockUpdates: StockItem[];
  removedStockIds: string[];
  removedMovementIds: string[];
  removedTransferIds: string[];
  movements: StockMovement[];
  payments: Payment[]; // new payment rows
  removedPaymentIds: string[];
  nextStockSeq: number;
  audit: AuditLog;
}

export function purchaseEditBlocker(db: DatabaseState, purchaseId: string): string | null {
  const p = db.purchases.find((x) => x.id === purchaseId);
  if (!p) return 'Purchase not found.';
  if (p.status === 'reversed') return 'A reversed purchase can only be viewed.';
  if (p.status !== 'completed') return 'Draft purchases are edited from the purchase form.';
  return null;
}

export function planPurchaseEdit(
  db: DatabaseState,
  purchaseId: string,
  input: SavePurchaseInput,
  actor: string,
  now = new Date().toISOString()
): Result<PurchaseEditPlan> {
  const blocker = purchaseEditBlocker(db, purchaseId);
  if (blocker) return { ok: false, error: blocker };
  const old = db.purchases.find((p) => p.id === purchaseId)!;
  const supplier = db.suppliers.find((s) => s.id === input.supplier_id);
  if (!supplier) return { ok: false, error: 'Please select a valid supplier.' };
  if (!input.supplier_invoice_number.trim()) return { ok: false, error: 'Supplier invoice number is required.' };
  if (!input.items.length) return { ok: false, error: 'Add at least one product line to the purchase.' };

  const oldItems = db.purchase_items.filter((i) => i.purchase_id === purchaseId);
  const oldStock = db.stock_items.filter((s) => s.purchase_id === purchaseId);
  const oldStockBySerial = new Map(oldStock.map((s) => [s.serial_number.trim().toUpperCase(), s]));
  const otherSerials = new Set(
    db.stock_items.filter((s) => s.purchase_id !== purchaseId).map((s) => s.serial_number.trim().toUpperCase())
  );
  const soldOnce = (stockId: string) => db.sale_items.some((si) => si.stock_item_id === stockId);
  const receivingStore = input.store_id || oldStock[0]?.store_id || db.stores.find((s) => s.active)?.id || null;

  let subtotal = 0;
  let discountTotal = 0;
  let taxableTotal = 0;
  let stockSeq = db.next_stock_seq;
  const items: PurchaseItem[] = [];
  const newStock: StockItem[] = [];
  const stockUpdates: StockItem[] = [];
  const movements: StockMovement[] = [];
  const keptStockIds = new Set<string>();
  const seenSerials = new Set<string>();

  for (let i = 0; i < input.items.length; i++) {
    const line = input.items[i];
    const product = db.products.find((p) => p.id === line.product_id);
    if (!product) return { ok: false, error: `Line ${i + 1}: Select a valid product.` };
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) return { ok: false, error: `Line ${i + 1}: Quantity must be a whole number >= 1.` };
    if (line.rate_per_gram <= 0) return { ok: false, error: `Line ${i + 1}: Rate per gram must be greater than 0.` };
    const serials = line.serial_numbers.map((s) => s.trim()).filter(Boolean);
    if (serials.length !== line.quantity) {
      return { ok: false, error: `Line ${i + 1} (${product.name}): Provide ${line.quantity} serial/certificate number(s) (currently ${serials.length}).` };
    }
    const gross = round2(line.quantity * (product.weight_grams * line.rate_per_gram + (line.making_charges || 0)));
    const disc = Math.max(0, round2(line.discount || 0));
    const taxable = Math.max(0, round2(gross - disc));
    const gst = round2((taxable * line.gst_rate) / 100);
    const unitCost = round2(taxable / line.quantity);
    subtotal = round2(subtotal + gross);
    discountTotal = round2(discountTotal + disc);
    taxableTotal = round2(taxableTotal + taxable);
    const prevLine = oldItems[i];
    items.push({
      id: prevLine?.id ?? createId('pi'),
      purchase_id: purchaseId,
      product_id: product.id,
      quantity: line.quantity,
      weight_grams: product.weight_grams,
      rate_per_gram: round2(line.rate_per_gram),
      making_charges: round2(line.making_charges || 0),
      discount: disc,
      taxable_amount: taxable,
      gst_rate: line.gst_rate,
      gst_amount: gst,
      total_amount: round2(taxable + gst),
      unit_cost: unitCost,
      serial_numbers: serials,
      created_at: prevLine?.created_at ?? now,
    });

    for (const sn of serials) {
      const key = sn.toUpperCase();
      if (seenSerials.has(key) || otherSerials.has(key)) {
        return { ok: false, error: `Duplicate certificate/serial number "${sn}". Every physical unit must have a unique serial number.` };
      }
      seenSerials.add(key);
      const existing = oldStockBySerial.get(key);
      if (existing && existing.product_id === product.id) {
        keptStockIds.add(existing.id);
        const patch = { purchase_price: unitCost, purchase_date: input.purchase_date, supplier_id: supplier.id };
        if (existing.purchase_price !== unitCost || existing.purchase_date !== input.purchase_date || existing.supplier_id !== supplier.id) {
          stockUpdates.push({ ...existing, ...patch, updated_at: now });
        }
        continue;
      }
      // New unit (or the same serial moved to another product: the old unit is removed below).
      const stockId = `STK-${stockSeq++}`;
      newStock.push({
        id: stockId, product_id: product.id, serial_number: sn, barcode: '', purchase_id: purchaseId,
        purchase_date: input.purchase_date, supplier_id: supplier.id, purchase_price: unitCost, status: 'Available',
        sale_id: null, sale_item_id: null, store_id: receivingStore,
        notes: `Invoice ${input.supplier_invoice_number.trim()}`, created_at: now, updated_at: now,
      });
      movements.push({
        id: createId('mov'), stock_item_id: stockId, product_id: product.id, serial_number: sn,
        movement_type: 'PURCHASE', reference_type: 'PURCHASE', reference_id: purchaseId, reference_number: old.purchase_number,
        previous_status: null, new_status: 'Available', notes: `Added to purchase ${old.purchase_number} (edited by ${actor})`,
        created_by: actor, created_at: now,
      });
    }
  }

  // Units no longer on the purchase are removed from stock, if never sold.
  const removedStock = oldStock.filter((s) => !keptStockIds.has(s.id));
  for (const s of removedStock) {
    if (s.status !== 'Available' || soldOnce(s.id)) {
      return {
        ok: false,
        error: `Serial "${s.serial_number}" is already ${s.status === 'Available' ? 'on a sales bill' : s.status}, so it cannot be removed from this purchase.`,
      };
    }
  }
  const removedIds = new Set(removedStock.map((s) => s.id));

  const tax = calculateTaxBreakdown(taxableTotal, input.gst_rate, input.tax_mode);
  const amountPaid = Math.min(tax.grandTotal, Math.max(0, round2(input.amount_paid || 0)));
  const oldPayments = db.payments.filter((p) => p.reference_type === 'purchase' && p.reference_id === purchaseId);
  const paymentChanged = amountPaid !== round2(old.amount_paid) || (amountPaid > 0 && input.payment_mode !== old.payment_mode);
  const payments: Payment[] =
    paymentChanged && amountPaid > 0
      ? [{
          id: createId('pay'), reference_type: 'purchase', reference_id: purchaseId, party_id: supplier.id,
          party_name: supplier.name, payment_date: input.purchase_date, mode: input.payment_mode, amount: amountPaid,
          notes: `Payment for ${old.purchase_number} (edited)`, created_by: actor, created_at: now,
        }]
      : [];
  const balance = round2(Math.max(0, tax.grandTotal - amountPaid));

  const purchase: Purchase = {
    ...old,
    supplier_id: supplier.id,
    supplier_invoice_number: input.supplier_invoice_number.trim(),
    purchase_date: input.purchase_date,
    tax_mode: input.tax_mode,
    subtotal,
    discount_total: discountTotal,
    taxable_amount: taxableTotal,
    gst_rate: input.gst_rate,
    cgst_amount: tax.cgst,
    sgst_amount: tax.sgst,
    igst_amount: tax.igst,
    gst_total: tax.gstTotal,
    grand_total: tax.grandTotal,
    amount_paid: amountPaid,
    balance_due: balance,
    payment_mode: input.payment_mode,
    payment_status: balance <= 0.01 ? 'paid' : amountPaid > 0 ? 'partial' : 'unpaid',
    notes: input.notes.trim(),
    updated_at: now,
  };

  const productName = (id: string) => db.products.find((p) => p.id === id)?.name ?? id;
  const supplierName = (id: string) => db.suppliers.find((s) => s.id === id)?.name ?? id;
  const changes = [
    ...diffFields(
      { ...old, supplier_id: supplierName(old.supplier_id) },
      { ...purchase, supplier_id: supplierName(purchase.supplier_id) },
      [
        ['supplier_id', 'Supplier'],
        ['supplier_invoice_number', 'Supplier invoice no'],
        ['purchase_date', 'Date'],
        ['tax_mode', 'Tax mode'],
        ['gst_rate', 'GST %'],
        ['notes', 'Notes'],
      ]
    ),
    ...diffPurchaseLines(oldItems, items, productName),
    ...diffFields(old, purchase, [
      ['taxable_amount', 'Taxable amount'],
      ['gst_total', 'GST'],
      ['grand_total', 'Grand total'],
      ['amount_paid', 'Paid'],
      ['balance_due', 'Balance due'],
      ['payment_mode', 'Payment mode'],
    ]),
  ];

  return {
    ok: true,
    plan: {
      purchase,
      items,
      removedItemIds: oldItems.slice(items.length).map((i) => i.id),
      newStock,
      stockUpdates,
      removedStockIds: [...removedIds],
      removedMovementIds: db.stock_movements.filter((m) => removedIds.has(m.stock_item_id)).map((m) => m.id),
      removedTransferIds: db.store_transfers.filter((t) => removedIds.has(t.stock_item_id)).map((t) => t.id),
      movements,
      payments,
      removedPaymentIds: paymentChanged ? oldPayments.map((p) => p.id) : [],
      nextStockSeq: stockSeq,
      audit: makeAuditLog({
        entity_type: 'purchase', entity_id: purchaseId, entity_number: old.purchase_number, action: 'edit',
        summary: changes.length ? `${changes.length} change(s)` : 'Saved without changes', changes, user_name: actor, now,
      }),
    },
  };
}

export function applyPurchaseEdit(prev: DatabaseState, plan: PurchaseEditPlan): DatabaseState {
  const itemById = new Map(plan.items.map((i) => [i.id, i]));
  const removedItems = new Set(plan.removedItemIds);
  const removedStock = new Set(plan.removedStockIds);
  const removedMov = new Set(plan.removedMovementIds);
  const removedTr = new Set(plan.removedTransferIds);
  const removedPay = new Set(plan.removedPaymentIds);
  const stockById = new Map(plan.stockUpdates.map((s) => [s.id, s]));
  const existingItemIds = new Set(prev.purchase_items.map((i) => i.id));
  return {
    ...prev,
    purchases: prev.purchases.map((p) => (p.id === plan.purchase.id ? plan.purchase : p)),
    purchase_items: [
      ...prev.purchase_items.filter((i) => !removedItems.has(i.id)).map((i) => itemById.get(i.id) ?? i),
      ...plan.items.filter((i) => !existingItemIds.has(i.id)),
    ],
    stock_items: [
      ...plan.newStock,
      ...prev.stock_items.filter((s) => !removedStock.has(s.id)).map((s) => stockById.get(s.id) ?? s),
    ],
    stock_movements: [...plan.movements, ...prev.stock_movements.filter((m) => !removedMov.has(m.id))],
    store_transfers: prev.store_transfers.filter((t) => !removedTr.has(t.id)),
    payments: [...plan.payments, ...prev.payments.filter((p) => !removedPay.has(p.id))],
    next_stock_seq: plan.nextStockSeq,
    audit_logs: [plan.audit, ...prev.audit_logs],
  };
}
