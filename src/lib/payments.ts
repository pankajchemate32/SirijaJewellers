import { round2 } from '../utils/format';

/**
 * Split payment helpers for the billing screen.
 *
 * With two or more payment rows, the last row shows what is still left to pay:
 * bill total minus every other row (never below zero). It follows the other
 * rows as they change, until the user types into the last row themselves.
 */
export function remainingForLastRow(grandTotal: number, otherRowAmounts: number[]): number {
  const others = otherRowAmounts.reduce((s, a) => s + (Number.isFinite(a) && a > 0 ? a : 0), 0);
  return Math.max(0, round2(grandTotal - others));
}

/** How far the payments are from the bill total: > 0 short (credit), < 0 over, 0 exact. */
export function splitDifference(grandTotal: number, amounts: number[]): number {
  return round2(grandTotal - amounts.reduce((s, a) => s + (a > 0 ? a : 0), 0));
}
