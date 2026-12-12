// Pure helpers for the venue plan screen: totals and the plan workflow steps.

import type { PlanRow, PlanStatus } from './api';

export function planTotals(rows: PlanRow[]) {
  return {
    value: rows.reduce((s, r) => s + r.revenue, 0),
    manDays: rows.filter((r) => r.discipline === 'labor').reduce((s, r) => s + (r.crew ?? 0) * (r.days ?? 0), 0),
    rows: rows.length,
  };
}

export const STATUS_STEPS: { status: PlanStatus; label: string }[] = [
  { status: 'draft', label: 'Draft' },
  { status: 'submitted', label: 'Submitted to client' },
  { status: 'signed_off', label: 'Client signed off' },
];

export const statusLabel = (s: PlanStatus) => STATUS_STEPS.find((x) => x.status === s)?.label ?? s;
