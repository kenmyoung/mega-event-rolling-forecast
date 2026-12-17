import { describe, expect, it } from 'vitest';
import { afterTeamStep, parsePastedPeople, positionCode, positionCodeNumber, teamHeld, teamLocked, teamStepProblem, teamSteps } from '../src/index.js';

describe('position codes', () => {
  it('are P-001 and up, and only generated codes count', () => {
    expect(positionCode(1)).toBe('P-001');
    expect(positionCode(1234)).toBe('P-1234');
    expect(positionCodeNumber(' p-012 ')).toBe(12);
    expect(positionCodeNumber('LEAD-1')).toBe(0);
  });
});

describe('team steps', () => {
  const at = (tier: string, revision: string | null = null, positions = 1) => ({ tier, revision, positions });
  it('walks Allowance, Estimate, Submitted, Approved and a revision', () => {
    expect(teamSteps(at('Allowance'))).toEqual(['ready']);
    expect(teamSteps(at('Estimate'))).toEqual(['unready', 'submit']);
    expect(teamSteps(at('Submitted'))).toEqual(['approve']);
    expect(teamSteps(at('Approved'))).toEqual(['revise']);
    expect(teamSteps(at('Approved', 'draft'))).toEqual(['submit']);
    expect(teamSteps(at('Approved', 'submitted'))).toEqual(['approve']);
    expect(afterTeamStep('revise', at('Approved'))).toEqual({ tier: 'Approved', revision: 'draft' });
    expect(afterTeamStep('approve', at('Approved', 'submitted'))).toEqual({ tier: 'Approved', revision: null });
  });
  it('needs a position before the estimate is ready', () => {
    expect(teamStepProblem('ready', at('Allowance', null, 0))).toBe('Add at least one position first.');
  });
  it('locks only an approved team with no revision, and holds positions while with the client', () => {
    expect(teamLocked(at('Approved'))).toMatch(/Start a revision/);
    expect(teamLocked(at('Approved', 'draft'))).toBeNull();
    expect(teamLocked(at('Submitted'))).toBeNull();
    expect(teamHeld(at('Submitted'))).toBe(true);
    expect(teamHeld(at('Approved', 'draft'))).toBe(false);
    expect(teamHeld(at('Estimate'))).toBe(false);
  });
});

describe('pasted people', () => {
  it('reads tabs or commas, matches codes ignoring capitals and reads pay only for those who see it', () => {
    const text = 'p-001\tAlex Lee\t2030-01-06\t\tOffer\t50%\t90000\t\nP-002,Sam Roe,2030-02-03,2030-06-30,,1,,';
    const rows = parsePastedPeople(text, ['P-001', 'P-002'], true);
    expect(rows.map((r) => r.problem)).toEqual([null, null]);
    expect(rows[0]).toMatchObject({ positionCode: 'P-001', name: 'Alex Lee', status: 'Offer', fte: 0.5, annualSalary: 90000, endDate: null });
    expect(rows[1]).toMatchObject({ status: 'Confirmed', fte: 1, endDate: '2030-06-30', annualSalary: null });
    expect(parsePastedPeople(text, ['P-001', 'P-002'], false)[0]!.annualSalary).toBeNull();
  });
  it('says what is wrong with a row', () => {
    const rows = parsePastedPeople('X-9\tA\t2030-01-01\nP-001\t\t2030-01-01\nP-001\tB\t01/02/2030\nP-001\tC\t2030-02-01\t2030-01-01\nP-001\tD\t2030-01-01\nP-001\td\t2030-01-01', ['P-001'], false);
    expect(rows.map((r) => r.problem)).toEqual([
      'No position has the code X-9',
      'Give a name',
      '"01/02/2030" is not a day: use YYYY-MM-DD',
      'The last day is before the start day',
      null,
      'd is already in this paste on P-001 from 2030-01-01',
    ]);
  });
});
