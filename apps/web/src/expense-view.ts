// Labels for Expense-line cost rows.

export const EXPENSE_BASES = ['Estimated', 'Quoted', 'Signed'] as const;

/** A cost row's basis in words. */
export function expenseBasisLabel(basis: string) {
  return basis === 'Signed' ? 'Signed (contract or PO)' : basis;
}
