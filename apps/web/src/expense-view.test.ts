import { describe, expect, it } from 'vitest';
import { expenseBasisLabel } from './expense-view';

describe('expense rows', () => {
  it('names each basis in words', () => {
    expect(expenseBasisLabel('Fallback')).toBe('Estimate');
    expect(expenseBasisLabel('Quoted')).toBe('Quoted');
    expect(expenseBasisLabel('Signed')).toBe('Signed (contract or PO)');
  });
});
