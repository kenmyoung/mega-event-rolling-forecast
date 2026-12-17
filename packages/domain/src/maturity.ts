// Line maturity rules shared by the API and the web app. Pure: no I/O.
//
// Every revenue line matures along one ladder: Allowance, Estimate, Submitted,
// Approved. Its commercial model sets the one path it takes:
//   - A rate-card line counts its revenue assumption until its estimate is
//     marked ready, then its quantity rows. At a venue that has a plan it is
//     submitted and approved with that plan; anywhere else, on the line.
//   - A Fixed line has an amount and no quantity rows. It is submitted and
//     approved on the line, and may go from Allowance straight to Submitted.
// A change after approval is a revision: the approved figure stays in the
// forecast until the client approves the revision.

import type { Right } from './roles.js';

/** The tiers a line can be at, least firm first. Actual is not one: what the client has been invoiced is the line's Actual. */
export const LINE_TIERS = ['Allowance', 'Estimate', 'Submitted', 'Approved'] as const;
export type LineTier = (typeof LINE_TIERS)[number];

/** An open revision of an approved line: being changed, or back with the client. */
export const REVISION_STATES = ['draft', 'submitted'] as const;
export type RevisionState = (typeof REVISION_STATES)[number];

/** A rate-card line at a venue that has a plan moves with that plan; the program-wide venue has none. */
export const onVenuePlan = (model: string, venueIsShared: boolean) => model === 'Rate card' && !venueIsShared;

export const LINE_STEPS = ['ready', 'unready', 'submit', 'approve', 'revise'] as const;
export type LineStep = (typeof LINE_STEPS)[number];

/** The right each step needs. Submitting, approving and revising use the venue plan's two rights. */
export const LINE_STEP_RIGHT: Record<LineStep, Right> = {
  ready: 'lines.manage',
  unready: 'lines.manage',
  submit: 'plan.submit',
  approve: 'plan.approve',
  revise: 'plan.submit',
};

export const LINE_STEP_LABEL: Record<LineStep, string> = {
  ready: 'Mark estimate ready',
  unready: 'Take back to allowance',
  submit: 'Submit to client',
  approve: 'Record client approval',
  revise: 'Start a revision',
};

export interface MaturityState {
  model: string;
  tier: string;
  revision: string | null;
  /** The line moves with its venue's plan. */
  onPlan: boolean;
  /** That plan's status, when the line is on one. */
  planStatus?: string;
  /** Live quantity rows on the line. */
  rows: number;
  /** A Fixed line's amount. */
  amount: number | null;
}

/**
 * Why a step cannot be taken now, or null when it can. The messages are shown
 * to the person as they are.
 */
export function lineStepProblem(step: LineStep, l: MaturityState): string | null {
  if (l.model === 'Expense') return 'An expense line has no revenue, so it has no tier.';
  const fixed = l.model === 'Fixed';
  const hasFigure = fixed ? (l.amount ?? 0) > 0 : l.rows > 0;
  const needFigure = fixed ? 'Enter the amount first.' : 'Add at least one quantity row first.';
  const planHeld = l.onPlan && l.planStatus !== 'draft';
  switch (step) {
    case 'ready':
      if (l.tier !== 'Allowance') return 'The estimate is already marked ready.';
      if (planHeld) return "This venue's plan is with the client. The estimate can be marked ready once a new plan version starts.";
      return hasFigure ? null : needFigure;
    case 'unready':
      if (l.tier !== 'Estimate') return l.tier === 'Allowance' ? 'The line is already at Allowance.' : 'The line has gone to the client, so it cannot go back to Allowance.';
      return planHeld ? "This venue's plan is with the client." : null;
    case 'submit':
      if (l.onPlan) return "This line is submitted with its venue's plan.";
      if (l.revision === 'draft') return hasFigure ? null : needFigure;
      if (l.revision === 'submitted' || l.tier === 'Submitted') return 'The line is already with the client.';
      if (l.tier === 'Approved') return 'The line is approved. Start a revision to change it.';
      // A Fixed line may skip the Estimate step.
      if (l.tier === 'Allowance' && !fixed) return 'Mark the estimate ready first.';
      return hasFigure ? null : needFigure;
    case 'approve':
      if (l.onPlan) return "This line is approved with its venue's plan.";
      return l.tier === 'Submitted' || l.revision === 'submitted' ? null : 'Submit the line to the client first.';
    case 'revise':
      if (l.onPlan) return "Start a new version of this venue's plan to revise the line.";
      if (l.tier !== 'Approved') return 'Only an approved line is revised.';
      return l.revision ? 'A revision is already open.' : null;
  }
}

/** The steps a line can take now, in the order they are offered. */
export const lineSteps = (l: MaturityState): LineStep[] => LINE_STEPS.filter((s) => lineStepProblem(s, l) === null);

/** Where a step leaves the line. */
export function afterLineStep(step: LineStep, l: { tier: string; revision: string | null }): { tier: LineTier; revision: RevisionState | null } {
  if (step === 'ready') return { tier: 'Estimate', revision: null };
  if (step === 'unready') return { tier: 'Allowance', revision: null };
  if (step === 'revise') return { tier: 'Approved', revision: 'draft' };
  if (step === 'submit') return l.revision ? { tier: 'Approved', revision: 'submitted' } : { tier: 'Submitted', revision: null };
  return { tier: 'Approved', revision: null };
}

/**
 * Whether a line's figure (its quantity rows, or a Fixed line's amount) can be
 * changed now. An approved figure changes only through a revision; a line on
 * a venue plan follows the plan, which is frozen once signed off.
 */
export function figureLocked(l: Pick<MaturityState, 'tier' | 'revision' | 'onPlan' | 'planStatus'>): string | null {
  if (l.onPlan) return l.planStatus === 'signed_off' ? "This venue's plan is signed off by the client. Start a new plan version to change its quantities." : null;
  if (l.tier === 'Approved' && !l.revision) return 'This line is approved by the client. Start a revision to change it.';
  return null;
}

/** How a line's place on the ladder reads, e.g. "Approved · revision with the client". */
export function tierText(l: { tier: string; revision: string | null }): string {
  if (l.revision === 'draft') return `${l.tier} · revision open`;
  if (l.revision === 'submitted') return `${l.tier} · revision with the client`;
  return l.tier;
}
