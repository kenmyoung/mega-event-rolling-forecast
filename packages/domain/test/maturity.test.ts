import { describe, expect, it } from 'vitest';
import { afterLineStep, commitmentCreateSchema, figureLocked, lineCreateSchema, lineStepProblem, lineSteps, onVenuePlan, tierText, type MaturityState } from '../src/index.js';

const rate = (extra: Partial<MaturityState> = {}): MaturityState => ({ model: 'Rate card', tier: 'Allowance', revision: null, onPlan: false, rows: 2, amount: null, ...extra });
const fixed = (extra: Partial<MaturityState> = {}): MaturityState => ({ model: 'Fixed', tier: 'Allowance', revision: null, onPlan: false, rows: 0, amount: 5000, ...extra });

describe('which lines move with a venue plan', () => {
  it('is a rate-card line at a venue other than the program-wide one', () => {
    expect(onVenuePlan('Rate card', false)).toBe(true);
    expect(onVenuePlan('Rate card', true)).toBe(false);
    expect(onVenuePlan('Fixed', false)).toBe(false);
    expect(onVenuePlan('Expense', false)).toBe(false);
  });
});

describe('a rate-card line with no venue plan', () => {
  it('goes Allowance, Estimate, Submitted, Approved, one step at a time', () => {
    expect(lineSteps(rate())).toEqual(['ready']);
    expect(lineSteps(rate({ tier: 'Estimate' }))).toEqual(['unready', 'submit']);
    expect(lineSteps(rate({ tier: 'Submitted' }))).toEqual(['approve']);
    expect(lineSteps(rate({ tier: 'Approved' }))).toEqual(['revise']);
    expect(afterLineStep('ready', rate())).toEqual({ tier: 'Estimate', revision: null });
    expect(afterLineStep('submit', rate({ tier: 'Estimate' }))).toEqual({ tier: 'Submitted', revision: null });
    expect(afterLineStep('approve', rate({ tier: 'Submitted' }))).toEqual({ tier: 'Approved', revision: null });
  });
  it('needs a quantity row before its estimate is ready, and cannot skip the estimate', () => {
    expect(lineStepProblem('ready', rate({ rows: 0 }))).toMatch(/quantity row/);
    expect(lineStepProblem('submit', rate())).toMatch(/ready first/);
  });
  it('goes back to Allowance only until it is submitted', () => {
    expect(lineStepProblem('unready', rate({ tier: 'Estimate' }))).toBeNull();
    expect(lineStepProblem('unready', rate({ tier: 'Submitted' }))).toMatch(/gone to the client/);
  });
  it('is revised after approval, and stays Approved until the revision is approved', () => {
    expect(afterLineStep('revise', rate({ tier: 'Approved' }))).toEqual({ tier: 'Approved', revision: 'draft' });
    expect(lineSteps(rate({ tier: 'Approved', revision: 'draft' }))).toEqual(['submit']);
    expect(afterLineStep('submit', rate({ tier: 'Approved', revision: 'draft' }))).toEqual({ tier: 'Approved', revision: 'submitted' });
    expect(lineSteps(rate({ tier: 'Approved', revision: 'submitted' }))).toEqual(['approve']);
    expect(afterLineStep('approve', rate({ tier: 'Approved', revision: 'submitted' }))).toEqual({ tier: 'Approved', revision: null });
  });
});

describe('a Fixed line', () => {
  it('can go from Allowance straight to Submitted, or through Estimate', () => {
    expect(lineSteps(fixed())).toEqual(['ready', 'submit']);
    expect(lineSteps(fixed({ tier: 'Estimate' }))).toEqual(['unready', 'submit']);
  });
  it('needs its amount first', () => {
    expect(lineStepProblem('ready', fixed({ amount: null }))).toMatch(/amount/);
    expect(lineStepProblem('submit', fixed({ amount: 0 }))).toMatch(/amount/);
  });
  it('takes an amount, which no other line has', () => {
    const base = { workstreamId: '00000000-0000-4000-8000-000000000001', venueId: '00000000-0000-4000-8000-000000000002', revenueCategoryId: '00000000-0000-4000-8000-000000000003' };
    expect(lineCreateSchema.parse({ ...base, model: 'Fixed', amount: 1200 }).amount).toBe(1200);
    expect(() => lineCreateSchema.parse({ ...base, model: 'Rate card', amount: 1200 })).toThrow(/Only a Fixed line/);
  });
});

describe('a line on a venue plan', () => {
  const planned = (extra: Partial<MaturityState> = {}) => rate({ onPlan: true, planStatus: 'draft', ...extra });
  it('is marked ready on the line and goes to the client with its plan', () => {
    expect(lineSteps(planned())).toEqual(['ready']);
    expect(lineSteps(planned({ tier: 'Estimate' }))).toEqual(['unready']);
    expect(lineStepProblem('submit', planned({ tier: 'Estimate' }))).toMatch(/venue's plan/);
    expect(lineSteps(planned({ tier: 'Approved', planStatus: 'signed_off' }))).toEqual([]);
  });
  it('is not marked ready while the plan is with the client', () => {
    expect(lineStepProblem('ready', planned({ planStatus: 'submitted' }))).toMatch(/with the client/);
  });
});

describe('changing a figure', () => {
  it('is free until the client approves it, then needs a revision', () => {
    expect(figureLocked(rate({ tier: 'Submitted' }))).toBeNull();
    expect(figureLocked(rate({ tier: 'Approved' }))).toMatch(/Start a revision/);
    expect(figureLocked(rate({ tier: 'Approved', revision: 'draft' }))).toBeNull();
  });
  it('follows the plan for a line on a venue plan', () => {
    expect(figureLocked(rate({ onPlan: true, planStatus: 'signed_off', tier: 'Approved' }))).toMatch(/new plan version/);
    expect(figureLocked(rate({ onPlan: true, planStatus: 'draft', tier: 'Approved', revision: 'draft' }))).toBeNull();
  });
});

describe('wording', () => {
  it('says when a revision is open', () => {
    expect(tierText({ tier: 'Estimate', revision: null })).toBe('Estimate');
    expect(tierText({ tier: 'Approved', revision: 'draft' })).toBe('Approved · revision open');
    expect(tierText({ tier: 'Approved', revision: 'submitted' })).toBe('Approved · revision with the client');
  });
});

describe('client records', () => {
  it('are invoices only', () => {
    const base = { reference: 'INV-1', lineId: '00000000-0000-4000-8000-000000000001', amount: 10 };
    // A client invoice has no type to choose: the field is accepted only as what it always is.
    expect(commitmentCreateSchema.parse(base).type).toBeUndefined();
    expect(commitmentCreateSchema.parse({ ...base, type: 'Invoice' }).type).toBe('Invoice');
    expect(() => commitmentCreateSchema.parse({ ...base, type: 'Budget Approved' })).toThrow();
  });
});
