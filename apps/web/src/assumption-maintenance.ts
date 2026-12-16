// Wording for the changes made to an assumption without a new version:
// details edited, retired, restored.

import type { AssumptionEvent } from './api';

const LABELS: Record<string, string> = { description: 'Description', owner: 'Owner', purpose: 'Purpose', valueType: 'Value type', per: 'Per' };
const shown = (v: string | undefined) => (v ? v : 'not set');

/** One line for the history, e.g. "Owner Ana → Ben; Purpose Margin → Labor uplift". */
export function eventText(e: AssumptionEvent): string {
  if (e.kind === 'retire') return 'Retired';
  if (e.kind === 'reactivate') return 'Restored';
  const parts = Object.keys(e.after)
    .filter((k) => k in LABELS)
    .map((k) => (k === 'description' ? 'Description changed' : `${LABELS[k]} ${shown(e.before[k])} → ${shown(e.after[k])}`));
  return parts.join('; ') || 'Details changed';
}
