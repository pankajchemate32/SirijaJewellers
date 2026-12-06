import { describe, expect, it } from 'vitest';
import { allocateUrd, customerUrdBalance, remainingOnBill, urdUseState } from '../../src/lib/urd';
import type { UrdAdjustment, UrdBill } from '../../src/types/database';

const bill = (id: string, customer_id: string, total: number, date: string, status: UrdBill['status'] = 'active'): UrdBill => ({
  id, urd_number: id.toUpperCase(), customer_id, customer_name: '', customer_mobile: '', urd_date: date, notes: '',
  total_amount: total, status, created_by: '', created_at: date, updated_at: date,
});
const adj = (urd_bill_id: string, amount: number): UrdAdjustment => ({
  id: `a_${urd_bill_id}_${amount}`, urd_bill_id, sale_id: 's', payment_id: 'p', customer_id: 'c1', amount, created_by: '', created_at: '',
});

describe('URD balance', () => {
  const bills = [bill('u1', 'c1', 1000, '2026-01-01'), bill('u2', 'c1', 500, '2026-02-01'), bill('u3', 'c2', 700, '2026-01-01'), bill('u4', 'c1', 900, '2026-01-05', 'cancelled')];

  it('adds up unused value of the customer’s active bills only', () => {
    expect(customerUrdBalance('c1', bills, [])).toBe(1500);
    expect(customerUrdBalance('c1', bills, [adj('u1', 400)])).toBe(1100);
    expect(remainingOnBill(bills[3], [])).toBe(0);
  });

  it('uses the oldest bills first, splitting across bills', () => {
    const r = allocateUrd('c1', 1000, bills, [adj('u1', 400)]);
    expect(r).toEqual({ ok: true, allocations: [{ urd_bill_id: 'u1', amount: 600 }, { urd_bill_id: 'u2', amount: 400 }] });
    expect(allocateUrd('c1', 1200, bills, [adj('u1', 400)]).ok).toBe(false);
  });

  it('never allocates more than the balance', () => {
    const r = allocateUrd('c1', 1500.01, bills, []);
    expect(r.ok).toBe(false);
    expect(allocateUrd('c1', 0, bills, []).ok).toBe(false);
  });

  it('allows using the exact balance, and shows use state', () => {
    const r = allocateUrd('c1', 1500, bills, []);
    expect(r.ok).toBe(true);
    expect(urdUseState(bills[0], [adj('u1', 1000)])).toBe('fully_used');
    expect(urdUseState(bills[0], [adj('u1', 10)])).toBe('partly_used');
    expect(urdUseState(bills[3], [])).toBe('cancelled');
  });
});
