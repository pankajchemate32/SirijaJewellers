import {
  AuditAction,
  AuditChange,
  AuditEntityType,
  AuditLog,
  Payment,
  PurchaseItem,
  SaleItem,
} from '../types/database';
import { createId, round2 } from '../utils/format';

/**
 * Bill change history. Every create / edit / cancel / delete of a sales bill,
 * purchase or URD bill adds one AuditLog row with field-level before/after
 * values. In Online Mode the database stamps who and when itself.
 */

type Value = string | number | boolean | null | undefined;

const norm = (v: Value): string | number | boolean | null => {
  if (v === undefined || v === null || v === '') return null;
  return typeof v === 'number' ? round2(v) : v;
};

/** Before/after for each listed field whose value differs. */
export function diffFields<T extends object>(
  before: T,
  after: T,
  fields: [keyof T & string, string][]
): AuditChange[] {
  const out: AuditChange[] = [];
  for (const [key, label] of fields) {
    const b = norm(before[key] as Value);
    const a = norm(after[key] as Value);
    if (b !== a) out.push({ field: label, before: b, after: a });
  }
  return out;
}

const money = (n: number) => `₹${round2(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "Cash ₹1,000.00 + Bank Transfer ₹500.00" (or "none"). */
export function describePayments(payments: Pick<Payment, 'mode' | 'amount'>[]): string {
  if (!payments.length) return 'none';
  return payments.map((p) => `${p.mode} ${money(p.amount)}`).join(' + ');
}

function describeSaleLine(i: SaleItem): string {
  return `${i.product_name} (${i.serial_number}) @ ${money(i.rate_per_gram)}/g, making ${money(i.making_charges)}, disc ${money(i.discount)} = ${money(i.line_total)}`;
}

/** Bill lines added, removed or changed, matched by certificate / serial number. */
export function diffSaleLines(before: SaleItem[], after: SaleItem[]): AuditChange[] {
  const out: AuditChange[] = [];
  const beforeBy = new Map(before.map((i) => [i.stock_item_id, i]));
  const afterBy = new Map(after.map((i) => [i.stock_item_id, i]));
  for (const b of before) {
    if (!afterBy.has(b.stock_item_id)) out.push({ field: `Line removed: ${b.serial_number}`, before: describeSaleLine(b), after: null });
  }
  for (const a of after) {
    const b = beforeBy.get(a.stock_item_id);
    if (!b) {
      out.push({ field: `Line added: ${a.serial_number}`, before: null, after: describeSaleLine(a) });
    } else if (describeSaleLine(a) !== describeSaleLine(b) || a.gst_rate !== b.gst_rate) {
      out.push({ field: `Line changed: ${a.serial_number}`, before: describeSaleLine(b), after: describeSaleLine(a) });
    }
  }
  return out;
}

function describePurchaseLine(i: PurchaseItem, productName: string): string {
  const serials = i.serial_numbers.length ? ` [${i.serial_numbers.join(', ')}]` : '';
  return `${productName} x${i.quantity} @ ${money(i.rate_per_gram)}/g, making ${money(i.making_charges)}, disc ${money(i.discount)} = ${money(i.total_amount)}${serials}`;
}

/** Purchase lines compared by position (product, qty, rates, serials). */
export function diffPurchaseLines(
  before: PurchaseItem[],
  after: PurchaseItem[],
  productName: (productId: string) => string
): AuditChange[] {
  const out: AuditChange[] = [];
  const n = Math.max(before.length, after.length);
  for (let i = 0; i < n; i++) {
    const b = before[i] ? describePurchaseLine(before[i], productName(before[i].product_id)) : null;
    const a = after[i] ? describePurchaseLine(after[i], productName(after[i].product_id)) : null;
    if (b !== a) out.push({ field: `Line ${i + 1}`, before: b, after: a });
  }
  return out;
}

export function makeAuditLog(input: {
  entity_type: AuditEntityType;
  entity_id: string;
  entity_number: string;
  action: AuditAction;
  summary: string;
  changes?: AuditChange[];
  user_name: string;
  now?: string;
}): AuditLog {
  return {
    id: createId('aud'),
    entity_type: input.entity_type,
    entity_id: input.entity_id,
    entity_number: input.entity_number,
    action: input.action,
    summary: input.summary,
    changes: input.changes ?? [],
    user_name: input.user_name,
    created_at: input.now ?? new Date().toISOString(),
  };
}

export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  create: 'Created',
  edit: 'Edited',
  delete: 'Deleted',
  cancel: 'Cancelled',
  reverse: 'Reversed',
  payment: 'Payment',
  attachment: 'Attachment',
};

export const AUDIT_ENTITY_LABELS: Record<AuditEntityType, string> = {
  sale: 'Sales bill',
  purchase: 'Purchase',
  urd: 'URD bill',
};

export function formatAuditValue(v: AuditChange['before']): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
}
