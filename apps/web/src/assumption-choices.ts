// What a field that picks an assumption offers: the live assumptions whose
// purpose the field takes, each shown with its description and value.
// An assumption already on the record is always shown, so old data reads as
// it is, with a note when the field would not offer it today.

import { ASSUMPTION_USES, type AssumptionUse } from '@rolling-forecast/domain';
import type { AssumptionRow } from './api';
import { showValue } from './assumption-values';

export interface AssumptionChoice {
  key: string;
  label: string;
  /** The value the forecast reads now: the adopted one, or nothing while it is only proposed. */
  value: number | null;
}

/** "A-004 · Laptop per hire ($1,400.00 per Each)" */
export function assumptionLabel(r: AssumptionRow): string {
  const v = r.active ?? r.proposed;
  const figure = v ? `${showValue(v.value, r.unit)}${r.per?.name ? ` per ${r.per.name}` : ''}` : '';
  const waiting = !r.active && r.proposed ? ', proposed: counts as zero until adopted' : '';
  return `${r.key}${r.description ? ` · ${r.description}` : ''}${figure ? ` (${figure}${waiting})` : ''}`;
}

export function assumptionChoices(rows: AssumptionRow[], use: AssumptionUse, current = ''): AssumptionChoice[] {
  const want = ASSUMPTION_USES[use].purpose;
  const out = rows
    .filter((r) => r.purpose === want && (r.active || r.proposed))
    .map((r) => ({ key: r.key, label: assumptionLabel(r), value: r.active?.value ?? null }))
    .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
  if (current && !out.some((o) => o.key === current)) {
    const row = rows.find((r) => r.key === current);
    const why = !row ? 'retired or not an assumption' : !(row.active || row.proposed) ? 'retired' : `its purpose is ${row.purpose}, not ${want}`;
    out.unshift({ key: current, label: `${current} (${why})`, value: row?.active?.value ?? null });
  }
  return out;
}

/** Where to send someone when a field has nothing to offer. */
export const noChoicesHint = (use: AssumptionUse) => `No assumption has the purpose ${ASSUMPTION_USES[use].purpose} yet. Add one under Assumptions.`;
