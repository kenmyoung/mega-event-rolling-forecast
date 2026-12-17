// Team plan rules shared by the API and the web app. Pure: no I/O.
//
// Each workstream's team matures as one: it has one tier, moved by the same
// four steps a forecast line takes (mark the estimate ready, submit to the
// client, record the client's approval, start a revision). Every position on
// the team is at the team's tier; its open seats stay one step less firm.
// While the team is approved with no revision open, what the client approved
// (headcount, charge-out role, charged share, uncharged windows) is locked.
// Filling seats, departures, pay and payroll actuals are never locked.

import { afterLineStep, LINE_STEP_LABEL, LINE_STEPS, type LineStep, type LineTier, type RevisionState } from './maturity.js';
import type { Right } from './roles.js';

/** The code the app gives the nth position of a program: P-001, P-002, … */
export const positionCode = (n: number) => `P-${String(n).padStart(3, '0')}`;
/** The number in a generated code, or 0 for a code that came from somewhere else. */
export const positionCodeNumber = (code: string) => {
  const m = /^P-(\d+)$/i.exec(code.trim());
  return m ? Number(m[1]) : 0;
};

export const TEAM_STEPS = LINE_STEPS;
export type TeamStep = LineStep;
export const TEAM_STEP_LABEL = LINE_STEP_LABEL;

/** Whoever maintains the team plan marks its estimate ready; submitting, approving and revising use the plan rights. */
export const TEAM_STEP_RIGHT: Record<TeamStep, Right> = {
  ready: 'team.manage',
  unready: 'team.manage',
  submit: 'plan.submit',
  approve: 'plan.approve',
  revise: 'plan.submit',
};

export interface TeamMaturityState {
  tier: string;
  revision: string | null;
  /** Live positions on the team. */
  positions: number;
}

/** Why a team cannot take a step now, or null when it can. The messages are shown as they are. */
export function teamStepProblem(step: TeamStep, t: TeamMaturityState): string | null {
  const needPositions = 'Add at least one position first.';
  switch (step) {
    case 'ready':
      if (t.tier !== 'Allowance') return 'The estimate is already marked ready.';
      return t.positions > 0 ? null : needPositions;
    case 'unready':
      if (t.tier !== 'Estimate') return t.tier === 'Allowance' ? 'The team is already at Allowance.' : 'The team has gone to the client, so it cannot go back to Allowance.';
      return null;
    case 'submit':
      if (t.revision === 'draft') return t.positions > 0 ? null : needPositions;
      if (t.revision === 'submitted' || t.tier === 'Submitted') return 'The team is already with the client.';
      if (t.tier === 'Approved') return 'The team is approved. Start a revision to change it.';
      if (t.tier === 'Allowance') return 'Mark the estimate ready first.';
      return t.positions > 0 ? null : needPositions;
    case 'approve':
      return t.tier === 'Submitted' || t.revision === 'submitted' ? null : 'Submit the team to the client first.';
    case 'revise':
      if (t.tier !== 'Approved') return 'Only an approved team is revised.';
      return t.revision ? 'A revision is already open.' : null;
  }
}

/** The steps a team can take now, in the order they are offered. */
export const teamSteps = (t: TeamMaturityState): TeamStep[] => TEAM_STEPS.filter((s) => teamStepProblem(s, t) === null);

/** Where a step leaves the team. */
export const afterTeamStep = (step: TeamStep, t: { tier: string; revision: string | null }): { tier: LineTier; revision: RevisionState | null } => afterLineStep(step, t);

/** Why what the client approved for a team cannot change now, or null. */
export function teamLocked(t: { tier: string; revision: string | null }): string | null {
  if (t.tier === 'Approved' && !t.revision) return 'This team is approved by the client. Start a revision to change its positions.';
  return null;
}

/** Whether a team is with the client or approved, so its positions cannot move to another workstream. */
export function teamHeld(t: { tier: string; revision: string | null }): boolean {
  return t.tier === 'Submitted' || (t.tier === 'Approved' && t.revision !== 'draft');
}

/** The fields of a position that the client approves: locked while its team is approved with no revision open. */
export const TEAM_LOCKED_FIELDS = ['weeks', 'roleItemId', 'chargedShare', 'unchargedWindows'] as const;

// ------------------------------------------------------------ pasted people

export const PEOPLE_PASTE_COLUMNS = ['Position code', 'Name', 'Start day', 'Last day', 'Status', 'Share of full time', 'Annual salary', 'Day cost'] as const;
export const PEOPLE_PASTE_MAX = 500;

export interface PastedPerson {
  line: number;
  positionCode: string;
  name: string;
  startDate: string;
  endDate: string | null;
  status: 'Offer' | 'Confirmed';
  fte: number;
  /** Null when the column was left empty or the reader may not see pay. */
  annualSalary: number | null;
  dayCost: number | null;
  problem: string | null;
}

const key = (v: string) => v.trim().toLowerCase();
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

function numberOf(text: string): number | null {
  const s = text.replace(/[,\s$]/g, '');
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n <= 1e12 ? n : null;
}

/** "50%", "0.5" and "50" all read as half time. */
function shareOf(text: string): number | null {
  const s = text.replace(/\s/g, '');
  if (!s) return 1;
  const pct = s.endsWith('%');
  const n = numberOf(pct ? s.slice(0, -1) : s);
  if (n === null) return null;
  const v = pct || n > 1 ? n / 100 : n;
  return v > 0 && v <= 1 ? v : null;
}

/**
 * Reads pasted rows, one person per row, in the order of PEOPLE_PASTE_COLUMNS.
 * Columns are tabs (as copied from a spreadsheet) or, when a row has no tab,
 * commas. Days are YYYY-MM-DD. Pay columns are read only when `seesPay`.
 */
export function parsePastedPeople(text: string, positionCodes: readonly string[], seesPay: boolean): PastedPerson[] {
  const codes = new Map(positionCodes.map((c) => [key(c), c]));
  const out: PastedPerson[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim()) return;
    const cells = (raw.includes('\t') ? raw.split('\t') : raw.split(',')).map((c) => c.trim());
    const [codeText = '', name = '', start = '', end = '', statusText = '', shareText = '', salaryText = '', dayCostText = ''] = cells;
    const status = key(statusText) === 'offer' ? 'Offer' : 'Confirmed';
    const fte = shareOf(shareText);
    const row: PastedPerson = {
      line: i + 1,
      positionCode: codes.get(key(codeText)) ?? codeText,
      name,
      startDate: start,
      endDate: end || null,
      status,
      fte: fte ?? 1,
      annualSalary: seesPay && salaryText ? numberOf(salaryText) : null,
      dayCost: seesPay && dayCostText ? numberOf(dayCostText) : null,
      problem: null,
    };
    const fail = (problem: string) => void out.push({ ...row, problem });
    if (cells.length > PEOPLE_PASTE_COLUMNS.length) return fail(`There are ${cells.length} columns; a row has at most ${PEOPLE_PASTE_COLUMNS.length}`);
    if (!codeText) return fail('Give the position code');
    if (!codes.has(key(codeText))) return fail(`No position has the code ${codeText}`);
    if (!name) return fail('Give a name');
    if (name.length > 200) return fail('The name is longer than 200 characters');
    if (!isDay(start)) return fail(start ? `"${start}" is not a day: use YYYY-MM-DD` : 'Give a start day');
    if (end && !isDay(end)) return fail(`"${end}" is not a day: use YYYY-MM-DD`);
    if (end && end < start) return fail('The last day is before the start day');
    if (statusText && !['offer', 'confirmed'].includes(key(statusText))) return fail(`"${statusText}" is not a status: use Offer or Confirmed`);
    if (fte === null) return fail(`"${shareText}" is not a share of full time: use a percentage up to 100`);
    if (seesPay && salaryText && row.annualSalary === null) return fail(`"${salaryText}" is not an amount for the salary`);
    if (seesPay && dayCostText && row.dayCost === null) return fail(`"${dayCostText}" is not an amount for the day cost`);
    // The same name starting the same day on one position is one person entered twice.
    if (out.some((o) => !o.problem && key(o.positionCode) === key(row.positionCode) && key(o.name) === key(name) && o.startDate === start)) return fail(`${name} is already in this paste on ${row.positionCode} from ${start}`);
    out.push(row);
  });
  return out;
}
