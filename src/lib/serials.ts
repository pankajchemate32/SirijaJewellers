import { SerialPrefixRule } from '../types/database';

/**
 * Purchase serial numbers from supplier-name rules.
 *
 * A rule says: when the supplier name contains `match_text` (any case), each new
 * coin / bar gets `prefix` + a running number padded to `digits` digits, e.g.
 * "ABC" -> ABC-000001, ABC-000002 ... The number keeps growing past 999999
 * (ABC-1000000). A rule with a blank match text is the default for every other
 * supplier. With no matching rule the serial stays blank for manual entry.
 *
 * Numbers are handed out by reserveSerials (one counter per tenant and prefix,
 * locked in the database in Online Mode), so two counters never get the same one.
 */

/** Picks the rule for a supplier: specific rules first (by priority), then the default rule. */
export function matchSerialRule(rules: SerialPrefixRule[], supplierName: string): SerialPrefixRule | null {
  const name = (supplierName || '').toUpperCase();
  const active = rules.filter((r) => r.active && r.prefix.trim());
  const specific = active
    .filter((r) => r.match_text.trim() && name.includes(r.match_text.trim().toUpperCase()))
    .sort((a, b) => a.priority - b.priority || b.match_text.length - a.match_text.length);
  if (specific.length) return specific[0];
  const fallback = active.filter((r) => !r.match_text.trim()).sort((a, b) => a.priority - b.priority);
  return fallback[0] ?? null;
}

export function formatSerial(prefix: string, value: number, digits = 6): string {
  if (!Number.isInteger(value) || value < 1) throw new Error('Serial running number must be a whole number from 1.');
  return `${prefix}${String(value).padStart(Math.max(1, digits), '0')}`;
}

/** The serials after `lastValue`: count of them, formatted. */
export function nextSerials(prefix: string, lastValue: number, count: number, digits = 6): string[] {
  const out: string[] = [];
  for (let i = 1; i <= count; i++) out.push(formatSerial(prefix, lastValue + i, digits));
  return out;
}

/** Normalises a prefix as typed in Settings: upper case, trimmed. */
export function cleanPrefix(prefix: string): string {
  return prefix.trim().toUpperCase();
}
