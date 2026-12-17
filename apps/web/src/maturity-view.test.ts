import { describe, expect, it } from 'vitest';
import { ladderIndex, maturityNote, tierChip, type MaturityLine } from './maturity-view';

const m = (v: number) => `$${v}`;
const line = (l: Partial<MaturityLine>): MaturityLine => ({ model: 'Rate card', tier: 'Allowance', revision: null, onPlan: false, amount: null, approvedAmount: null, revenueEac: 1000, uncountedRevenue: 0, ...l });

describe('line maturity on screen', () => {
  it('shows the tier as a chip, and a revision beside it', () => {
    expect(tierChip({ tier: 'Allowance', revision: null })).toEqual({ text: 'Allowance', tone: 'risk' });
    expect(tierChip({ tier: 'Approved', revision: null })).toEqual({ text: 'Approved', tone: 'good' });
    expect(tierChip({ tier: 'Approved', revision: 'draft' })).toEqual({ text: 'Approved · revision open', tone: 'amber' });
    expect(tierChip({ tier: 'Approved', revision: 'submitted' }).text).toBe('Approved · revision with the client');
    expect(['Allowance', 'Estimate', 'Submitted', 'Approved'].map(ladderIndex)).toEqual([0, 1, 2, 3]);
  });

  it('says what the forecast counts at Allowance, and what is not counted yet', () => {
    expect(maturityNote(line({}), 0, m)).toBe('The forecast counts this line’s revenue assumption, $1000. Add quantity rows, then mark the estimate ready.');
    expect(maturityNote(line({ uncountedRevenue: 800 }), 2, m)).toBe('The forecast counts this line’s revenue assumption, $1000. Its 2 quantity rows price at $800, which is not counted until the estimate is marked ready.');
    expect(maturityNote(line({ model: 'Fixed' }), 0, m)).toMatch(/Enter the amount that will be submitted to the client\.$/);
    expect(maturityNote(line({ model: 'Fixed', amount: 500 }), 0, m)).toMatch(/Its amount of \$500 counts once the estimate is marked ready or the line is submitted to the client\.$/);
  });

  it('says where an estimate, a submitted line and an approved line go next', () => {
    expect(maturityNote(line({ tier: 'Estimate', onPlan: true }), 3, m)).toBe('The estimate is ready, so the forecast counts the quantity rows at client rates. Next it goes to the client with its venue plan.');
    expect(maturityNote(line({ tier: 'Submitted', model: 'Fixed', amount: 500 }), 0, m)).toBe('With the client. The forecast counts the amount. The client’s approval is recorded on the line.');
    expect(maturityNote(line({ tier: 'Approved', onPlan: true }), 3, m)).toMatch(/A change now needs a new version of the venue plan/);
    expect(maturityNote(line({ tier: 'Approved' }), 3, m)).toMatch(/A change now needs a revision/);
  });

  it('keeps the approved figure in view while a revision is open', () => {
    expect(maturityNote(line({ tier: 'Approved', revision: 'draft', uncountedRevenue: 1200 }), 3, m)).toBe(
      'A revision is open. The forecast still counts what the client approved, $1000. The revised quantities price at $1200, and will count once the client approves the revision.',
    );
    expect(maturityNote(line({ tier: 'Approved', revision: 'submitted', model: 'Fixed', amount: 1500, approvedAmount: 1000, onPlan: false }), 0, m)).toBe(
      'The revision is with the client. The forecast still counts what the client approved, $1000. The revised amount is $1500, and will count once the client approves the revision.',
    );
  });
});
