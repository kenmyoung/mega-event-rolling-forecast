// Labels for Expense-line cost rows.

export const EXPENSE_BASES = ['Fallback', 'Quoted', 'Signed'] as const;

/** A cost row's basis in words: Fallback reads as an estimate. */
export function expenseBasisLabel(basis: string) {
  return basis === 'Fallback' ? 'Estimate' : basis === 'Signed' ? 'Signed (contract or PO)' : basis;
}
