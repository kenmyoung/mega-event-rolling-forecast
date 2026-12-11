// Wording for maintaining assumptions: what uses a key, and the changes made
// to a key without a new version (labels edited, retired, reactivated).

import type { AssumptionEvent } from './api';

export interface Usage {
  revenueLines: number;
  marginLines: number;
  fallbackItems: number;
  teamPositions?: number;
}

const count = (n: number | undefined, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : '');

/** "2 lines as a revenue estimate, 1 team position", or '' when nothing uses it. */
export function usageText(u: Usage): string {
  return [
    count(u.revenueLines, 'line as a revenue estimate', 'lines as a revenue estimate'),
    count(u.marginLines, 'line as a margin', 'lines as a margin'),
    count(u.fallbackItems, 'catalog item as a fallback margin', 'catalog items as a fallback margin'),
    count(u.teamPositions, 'team position for benefits or bonus', 'team positions for benefits or bonus'),
  ]
    .filter(Boolean)
    .join(', ');
}

const LABELS: Record<string, string> = { confidence: 'Confidence', owner: 'Owner', description: 'Description' };
const shown = (v: string | undefined) => (v ? v : 'not set');

/** One line for the history, e.g. "Confidence 50% → 75%; Owner Ana → Ben". */
export function eventText(e: AssumptionEvent): string {
  if (e.kind === 'retire') return 'Retired';
  if (e.kind === 'reactivate') return 'Reactivated';
  const parts = Object.keys(e.after)
    .filter((k) => k in LABELS)
    .map((k) => (k === 'description' ? 'Description changed' : `${LABELS[k]} ${shown(e.before[k])} → ${shown(e.after[k])}`));
  return parts.join('; ') || 'Details changed';
}

export const CONFIDENCE_LEVELS = ['25%', '50%', '75%', '100%'];

/** The confidence choices, keeping a value set before these levels existed. */
export const confidenceChoices = (current: string) => (current && !CONFIDENCE_LEVELS.includes(current) ? [current, ...CONFIDENCE_LEVELS] : CONFIDENCE_LEVELS);
