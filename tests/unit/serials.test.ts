import { describe, expect, it } from 'vitest';
import { formatSerial, matchSerialRule, nextSerials } from '../../src/lib/serials';
import type { SerialPrefixRule } from '../../src/types/database';

const rule = (id: string, match_text: string, prefix: string, priority = 10, digits = 6, active = true): SerialPrefixRule => ({
  id, match_text, prefix, digits, priority, active, created_at: '', updated_at: '',
});

describe('purchase serial rules', () => {
  const rules = [rule('abc', 'ABC', 'ABC-', 1), rule('def', '', 'GEN-', 50, 5)];

  it('matches ABC anywhere in the supplier name, any case', () => {
    expect(matchSerialRule(rules, 'Shree abc Bullion')?.id).toBe('abc');
    expect(matchSerialRule(rules, 'ABC')?.id).toBe('abc');
  });

  it('falls back to the default rule, or none', () => {
    expect(matchSerialRule(rules, 'MMTC-PAMP')?.id).toBe('def');
    expect(matchSerialRule([rules[0]], 'MMTC-PAMP')).toBeNull();
  });

  it('ignores inactive rules', () => {
    expect(matchSerialRule([rule('abc', 'ABC', 'ABC-', 1, 6, false)], 'ABC Traders')).toBeNull();
  });

  it('formats with zero padding and keeps growing past 999999', () => {
    expect(formatSerial('ABC-', 1)).toBe('ABC-000001');
    expect(nextSerials('ABC-', 999998, 3)).toEqual(['ABC-999999', 'ABC-1000000', 'ABC-1000001']);
    expect(() => formatSerial('ABC-', 0)).toThrow();
  });
});
