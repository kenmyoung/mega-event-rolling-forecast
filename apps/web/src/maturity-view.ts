// Pure helpers for showing where a line is on its path: the five tiers, the
// chip, and a sentence saying what the forecast counts for the line now.

import { tierText } from '@rolling-forecast/domain';

/** The five tiers as a line moves through them. Actual is what the client has been invoiced. */
export const LADDER = ['Allowance', 'Estimate', 'Submitted', 'Approved', 'Actual'] as const;

export interface MaturityLine {
  model: string;
  tier: string;
  revision: 'draft' | 'submitted' | null;
  onPlan?: boolean;
  amount: number | null;
  approvedAmount: number | null;
  revenueEac: number;
  uncountedRevenue?: number;
}

const CHIP: Record<string, string> = { Allowance: 'risk', Estimate: '', Submitted: 'blue', Approved: 'good' };

/** The chip for a line's tier: its text, and the colour class that goes with it. A revision shows in amber. */
export function tierChip(l: Pick<MaturityLine, 'tier' | 'revision'>): { text: string; tone: string } {
  return { text: tierText(l), tone: l.revision ? 'amber' : (CHIP[l.tier] ?? '') };
}

/** How far along the ladder a line is: the index of its tier. */
export const ladderIndex = (tier: string) => Math.max(0, (LADDER as readonly string[]).indexOf(tier));

/**
 * What the forecast counts for the line now, and what would change it.
 * `rows` is the number of quantity rows on the line; `m` formats money.
 */
export function maturityNote(l: MaturityLine, rows: number, m: (v: number) => string): string {
  const fixed = l.model === 'Fixed';
  const uncounted = l.uncountedRevenue ?? 0;
  const via = l.onPlan ? "its venue plan" : 'the line';
  if (l.revision) {
    const where = l.revision === 'draft' ? 'A revision is open.' : 'The revision is with the client.';
    const revised = fixed ? `The revised amount is ${m(l.amount ?? 0)}` : `The revised quantities price at ${m(uncounted)}`;
    return `${where} The forecast still counts what the client approved, ${m(l.revenueEac)}. ${revised}, and will count once the client approves ${l.onPlan ? 'the new plan version' : 'the revision'}.`;
  }
  if (l.tier === 'Allowance') {
    const base = `The forecast counts this line’s revenue assumption, ${m(l.revenueEac)}.`;
    if (fixed) return `${base} ${(l.amount ?? 0) > 0 ? `Its amount of ${m(l.amount ?? 0)} counts once the estimate is marked ready or the line is submitted to the client.` : 'Enter the amount that will be submitted to the client.'}`;
    return `${base} ${rows ? `Its ${rows} quantity ${rows === 1 ? 'row prices' : 'rows price'} at ${m(uncounted)}, which is not counted until the estimate is marked ready.` : 'Add quantity rows, then mark the estimate ready.'}`;
  }
  const counts = fixed ? 'the amount' : 'the quantity rows at client rates';
  if (l.tier === 'Estimate') return `The estimate is ready, so the forecast counts ${counts}. Next it goes to the client${l.onPlan ? ' with its venue plan' : ''}.`;
  if (l.tier === 'Submitted') return `With the client. The forecast counts ${counts}. The client’s approval is recorded on ${via}.`;
  return `Approved by the client. The forecast counts ${counts}. A change now needs ${l.onPlan ? 'a new version of the venue plan' : 'a revision'}, and this figure stays until the client approves it.`;
}
