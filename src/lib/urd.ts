import { UrdAdjustment, UrdBill } from '../types/database';
import { round2 } from '../utils/format';

/**
 * URD (old gold) balance rules.
 *
 * A customer's available URD balance = value of their active URD bills minus
 * everything already adjusted against sales bills. When a sales bill uses URD,
 * the amount is taken from the customer's oldest URD bills first and each part
 * is recorded as an adjustment linked to its URD bill, the sales bill and the
 * payment line. The database checks the same limit again (with a row lock),
 * so two counters can never use the same old gold twice.
 */

export function usedOnBill(urdBillId: string, adjustments: UrdAdjustment[]): number {
  return round2(adjustments.filter((a) => a.urd_bill_id === urdBillId).reduce((s, a) => s + a.amount, 0));
}

export function remainingOnBill(bill: UrdBill, adjustments: UrdAdjustment[]): number {
  if (bill.status !== 'active') return 0;
  return round2(Math.max(0, bill.total_amount - usedOnBill(bill.id, adjustments)));
}

export type UrdUseState = 'open' | 'partly_used' | 'fully_used' | 'cancelled';

export function urdUseState(bill: UrdBill, adjustments: UrdAdjustment[]): UrdUseState {
  if (bill.status === 'cancelled') return 'cancelled';
  const used = usedOnBill(bill.id, adjustments);
  if (used <= 0.005) return 'open';
  return remainingOnBill(bill, adjustments) <= 0.005 ? 'fully_used' : 'partly_used';
}

export function customerUrdBalance(customerId: string, bills: UrdBill[], adjustments: UrdAdjustment[]): number {
  return round2(
    bills
      .filter((b) => b.customer_id === customerId && b.status === 'active')
      .reduce((s, b) => s + remainingOnBill(b, adjustments), 0)
  );
}

export interface UrdAllocation {
  urd_bill_id: string;
  amount: number;
}

/**
 * Splits `amount` over the customer's URD bills, oldest first.
 * Fails when the amount is more than the available balance.
 */
export function allocateUrd(
  customerId: string,
  amount: number,
  bills: UrdBill[],
  adjustments: UrdAdjustment[]
): { ok: true; allocations: UrdAllocation[] } | { ok: false; error: string } {
  const want = round2(amount);
  if (!(want > 0)) return { ok: false, error: 'URD amount must be greater than zero.' };
  const available = customerUrdBalance(customerId, bills, adjustments);
  if (want > available + 0.005) {
    return {
      ok: false,
      error: `URD amount ₹${want.toFixed(2)} is more than the customer's available URD balance of ₹${available.toFixed(2)}.`,
    };
  }
  const open = bills
    .filter((b) => b.customer_id === customerId && b.status === 'active')
    .sort((a, b) => a.urd_date.localeCompare(b.urd_date) || a.created_at.localeCompare(b.created_at) || a.urd_number.localeCompare(b.urd_number));
  const allocations: UrdAllocation[] = [];
  let left = want;
  for (const bill of open) {
    if (left <= 0.005) break;
    const room = remainingOnBill(bill, adjustments);
    if (room <= 0.005) continue;
    const take = round2(Math.min(room, left));
    allocations.push({ urd_bill_id: bill.id, amount: take });
    left = round2(left - take);
  }
  if (left > 0.005) return { ok: false, error: 'Not enough URD balance.' };
  return { ok: true, allocations };
}

/**
 * The tunch (fine gold %) in a URD line's purity text.
 * "91.6" → 91.6, "916" → 91.6, "22K" → 91.67, "22K (916)" → 91.6.
 * Blank or unreadable → 100, so the amount is plain net weight x rate.
 */
export function urdTunchPercent(purity: string | undefined | null): number {
  const text = String(purity ?? '').trim();
  if (!text) return 100;
  const karat = /^(\d{1,2}(?:\.\d+)?)\s*(k|kt|karat|carat)$/i.exec(text);
  if (karat) return Math.min(100, (parseFloat(karat[1]) / 24) * 100);
  const numbers = text.match(/\d+(?:\.\d+)?/g);
  if (!numbers) return 100;
  let n = parseFloat(numbers[numbers.length - 1]);
  if (n > 100) n = n / 10; // per-mille, e.g. 916 or 999.9
  return n > 0 && n <= 100 ? n : 100;
}

/** URD line amount: net weight x rate x tunch %, rounded to the nearest rupee. */
export function urdLineAmount(netWeight: number, ratePerGram: number, purity?: string): number {
  const tunch = purity === undefined ? 100 : urdTunchPercent(purity);
  return Math.round((Number(netWeight) || 0) * (Number(ratePerGram) || 0) * (tunch / 100));
}
