import { describe, expect, it } from 'vitest';
import { bandLists, bandsToEngine, bandsUpdateSchema, CLIENT_RATE_TIERS, COST_COMMITMENT_TIERS, mixCreateSchema, PLAN_TIERS, programCreateSchema, QUANTITY_TIERS, quantityRowSchema, STARTER_BANDS, SUPPLIER_RATE_TIERS, TIER_LIST_KEYS, TIER_LISTS } from '../src/index.js';

describe('tiers', () => {
  it('are four fixed lists, least firm first, plus the revenue commitment list the forecast still uses', () => {
    expect(QUANTITY_TIERS).toEqual(['Allowance', 'Estimate', 'Submitted', 'Approved', 'Actual']);
    expect(CLIENT_RATE_TIERS).toEqual(['Draft', 'Submitted', 'Agreed']);
    expect(SUPPLIER_RATE_TIERS).toEqual(['Estimated', 'Quoted', 'Signed']);
    expect(COST_COMMITMENT_TIERS).toEqual(['Margin assumption', 'PO issued', 'Invoiced']);
    expect(TIER_LIST_KEYS).toEqual(['quantity', 'clientRate', 'supplierRate', 'costCommitment', 'revenueCommitment']);
  });
  it('start with percentages for every tier, never with the low above the high', () => {
    for (const list of TIER_LIST_KEYS) {
      expect(STARTER_BANDS[list].map((b) => b.tier), list).toEqual([...TIER_LISTS[list]]);
      for (const b of STARTER_BANDS[list]) expect(b.low, `${list} ${b.tier}`).toBeLessThanOrEqual(b.high);
    }
  });
  it('move venue plan rows to fixed quantity tiers: Submitted, then Approved', () => {
    expect(PLAN_TIERS).toEqual({ submitted: 'Submitted', signedOff: 'Approved' });
    expect(QUANTITY_TIERS.indexOf(PLAN_TIERS.submitted)).toBeLessThan(QUANTITY_TIERS.indexOf(PLAN_TIERS.signedOff));
  });
  it('let a program change percentages only: names and order are refused if they differ', () => {
    const client = STARTER_BANDS.clientRate;
    expect(bandsUpdateSchema.parse({ clientRate: client.map((b) => ({ ...b, low: -0.2 })) }).clientRate!.map((b) => b.low)).toEqual([-0.2, -0.2, -0.2]);
    expect(() => bandsUpdateSchema.parse({ clientRate: [{ ...client[0]!, tier: 'Renamed' }, client[1], client[2]] })).toThrow(/fixed/);
    expect(() => bandsUpdateSchema.parse({ clientRate: [client[1], client[0], client[2]] })).toThrow(/fixed/);
    expect(() => bandsUpdateSchema.parse({ clientRate: client.slice(0, 2) })).toThrow(/fixed/);
    expect(() => bandsUpdateSchema.parse({ clientRate: [...client, { tier: 'Extra', low: 0, high: 0 }] })).toThrow(/fixed/);
    expect(() => bandsUpdateSchema.parse({ clientRate: client.map((b) => ({ ...b, low: 0.1, high: 0 })) })).toThrow(/low percentage/);
  });
  it('fill any tier with no stored row from the starter percentages, in the fixed order', () => {
    const lists = bandLists([{ list: 'quantity', tier: 'Approved', low: -0.01, high: 0.02 }, { list: 'quantity', tier: 'Not a tier', low: -1, high: 1 }]);
    expect(lists.quantity.map((b) => b.tier)).toEqual([...QUANTITY_TIERS]);
    expect(lists.quantity[3]).toEqual({ tier: 'Approved', low: -0.01, high: 0.02 });
    expect(lists.quantity[0]).toEqual(STARTER_BANDS.quantity[0]);
    expect(lists.supplierRate).toEqual(STARTER_BANDS.supplierRate);
  });
  it('reach the engine as lookups, with lump-sum amounts ranged by the two commitment lists', () => {
    const e = bandsToEngine(STARTER_BANDS);
    expect(Object.keys(e.quantity)).toEqual([...QUANTITY_TIERS]);
    expect(e.clientRate.Draft).toEqual({ low: -0.1, high: 0 });
    expect(Object.keys(e.lumpSum).sort()).toEqual(['Assumption', 'Budget approved', 'Fixed contract', 'Invoiced', 'Margin assumption', 'PO issued']);
  });
  it('are the only values a quantity row can carry', () => {
    expect(quantityRowSchema.parse({ itemId: '00000000-0000-4000-8000-000000000001', quantity: 1, tier: 'Submitted' }).tier).toBe('Submitted');
    expect(() => quantityRowSchema.parse({ itemId: '00000000-0000-4000-8000-000000000001', quantity: 1, tier: 'Roughly' })).toThrow();
  });
});

describe('a new program', () => {
  it('needs a currency and phasing period, and defaults the rest', () => {
    const p = programCreateSchema.parse({ code: 'NEW-1', name: 'New', currency: 'usd', asOfDate: '2031-01-31', phasingStart: '2031-01', phasingMonths: 12 });
    expect(p).toMatchObject({ stage: 'Pursuit', currency: 'USD', contingencyBudget: 0, managementReservePct: 0, drawdownApprovalThreshold: 0, client: '' });
    expect(() => programCreateSchema.parse({ code: 'NEW-1', name: 'New', asOfDate: '2031-01-31', phasingStart: '2031-01', phasingMonths: 12 })).toThrow();
    expect(() => programCreateSchema.parse({ code: 'NEW-1', name: 'New', currency: 'USD', asOfDate: '2031-01-31' })).toThrow();
  });
});

describe('mix profiles', () => {
  it('requires shares to total 100%', () => {
    const id = '00000000-0000-4000-8000-000000000000';
    expect(() => mixCreateSchema.parse({ code: 'M', components: [{ itemId: id, share: 0.9 }] })).toThrow(/100%/);
    expect(mixCreateSchema.parse({ code: 'M', components: [{ itemId: id, share: 1 }] }).components).toHaveLength(1);
  });
});
