import { describe, expect, it } from 'vitest';
import { urdLineAmount, urdTunchPercent } from '../../src/lib/urd';

describe('URD amount from tunch', () => {
  it('reads the tunch % in the forms people type', () => {
    expect(urdTunchPercent('91.6')).toBe(91.6);
    expect(urdTunchPercent('916')).toBeCloseTo(91.6);
    expect(urdTunchPercent('22K (916)')).toBeCloseTo(91.6);
    expect(urdTunchPercent('22K')).toBeCloseTo(91.667, 2);
    expect(urdTunchPercent('')).toBe(100);
    expect(urdTunchPercent('old')).toBe(100);
  });

  it('amount = net weight x rate x tunch %, rounded to the rupee', () => {
    expect(urdLineAmount(10, 7920, '91.6')).toBe(72547);
    expect(urdLineAmount(2.345, 7920, '91.6')).toBe(17012); // 17012.03 rounded
    expect(urdLineAmount(10, 7920, '')).toBe(79200);
    expect(urdLineAmount(10, 7920)).toBe(79200);
  });
});
