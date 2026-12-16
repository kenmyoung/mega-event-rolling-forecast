// People on the team plan: who fills each seat, their dates and pay, and the
// open seats still to fill. Staffing (team.staff) adds people, records
// departures and sets when open seats are expected; it never changes the plan.
// Pay shows only with pay.view; names and dates with team.people.view.

import { TEAM_END_REASONS } from '@rolling-forecast/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useId, useState, type ReactNode } from 'react';
import { api, type TeamOneTimeCost, type TeamOpenSeatHire, type TeamUnbilledSpan, type TeamEndReason, type TeamOpening, type TeamPerson, type TeamSeats, type TeamStaffing } from '../api';
import { DeleteWithReason } from '../components/LineEditing';
import { useProgram } from '../components/Shell';
import { UnsavedNote, UnsavedScope, useDiscardGuard, useUnsavedChanges } from '../components/Unsaved';
import { ErrorBox, Kpi, Skeletons } from '../components/ui';
import { date, money, month, number, pct } from '../format';
import { FORECAST_KEYS } from '../queries';
import { nextDay, personState, seatSummary } from '../team-plan-view';

const KEYS = ['team', 'team-staffing', 'team-actuals', ...FORECAST_KEYS, 'snapshots'];

export function useTeamRefresh() {
  const qc = useQueryClient();
  return () => Promise.all(KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

const parseNum = (s: string) => {
  const n = Number(s.replace(/[,\s]/g, ''));
  return s.trim() !== '' && Number.isFinite(n) ? n : null;
};

function F({ label, hint, children }: { label: string; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="form-field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

export function SeatChip({ seats, late }: { seats: TeamSeats | null; late?: boolean }) {
  const s = seatSummary(seats, late);
  const cls = s.kind === 'good' ? 'good' : s.kind === 'warn' ? 'risk' : s.kind === 'open' ? 'amber' : '';
  return <span className={`chip wrap ${cls}`}>{s.text}</span>;
}

/** What the people panel needs to know about a position, from either the plan or the staffing view. */
export interface SeatPosition {
  id: string;
  code: string;
  title: string;
  employment: 'Employee' | 'Contractor';
  version: number;
  openSeatsFrom: string | null;
  seats: TeamSeats | null;
  opening: TeamOpening | null;
  unbilledDays: number;
  unbilledSpans?: TeamUnbilledSpan[];
  gapDays: number;
  lastDay: string | null;
  people?: TeamPerson[];
  annualSalary?: number;
  dayCost?: number;
  openSeatHires?: TeamOpenSeatHire[];
}

interface Access {
  currency: string;
  asOfDate: string;
  canStaff: boolean;
  canManage: boolean;
  canSeePay: boolean;
}

type Mode =
  | { kind: 'idle' }
  | { kind: 'add'; replaces?: TeamPerson }
  | { kind: 'edit'; person: TeamPerson }
  | { kind: 'leave'; person: TeamPerson }
  | { kind: 'remove'; person: TeamPerson }
  | { kind: 'one-time'; person: TeamPerson };

/** The people on one position, with the staffing actions. */
export function PeoplePanel({ p, access }: { p: SeatPosition; access: Access }) {
  const { programId } = useProgram();
  const refresh = useTeamRefresh();
  const [mode, setMode] = useState<Mode>({ kind: 'idle' });
  // One person form at a time: opening another closes the current one.
  const forms = useDiscardGuard();
  const m = (v: number) => money(v, access.currency, { compact: false });
  const people = p.people ?? [];
  const replaced = new Set(people.map((x) => x.replacesId).filter(Boolean));
  const match = useMutation({
    mutationFn: (charge: boolean) => api(`/programs/${programId}/team/positions/${p.id}/match-people`, { method: 'POST', body: { version: p.version, charge } }),
    onSuccess: refresh,
  });
  const fillFrom = p.opening?.expectedFrom ?? p.opening?.neededFrom ?? access.asOfDate;

  return (
    <UnsavedScope scope={forms.scope}>
    <div className="people-panel">
      <div className="toolbar" style={{ alignItems: 'center' }}>
        <h3 className="mini-head" style={{ margin: 0 }}>
          People
        </h3>
        <SeatChip seats={p.seats} late={p.opening?.late} />
        {access.canStaff && mode.kind === 'idle' && (
          <button type="button" className="btn primary small" onClick={() => void forms.guard(() => setMode({ kind: 'add' }))}>
            Fill seat
          </button>
        )}
      </div>

      {mode.kind === 'add' && (
        <PersonForm
          position={p}
          access={access}
          replaces={mode.replaces}
          defaultStart={mode.replaces?.lastDay ? maxDate(nextDay(mode.replaces.lastDay), fillFrom) : fillFrom}
          onDone={() => setMode({ kind: 'idle' })}
        />
      )}

      {!people.length ? (
        <p className="hint">No one in these seats yet. Until someone is added, open seats are forecast at the budget salary (or the estimate from the role’s rate) from their expected start.</p>
      ) : (
        <div className="table-wrap">
          <table className="data compact">
            <thead>
              <tr>
                <th>Name</th>
                <th>Dates</th>
                <th>Status</th>
                {access.canSeePay && <th className="num">Pay</th>}
                {access.canSeePay && <th className="num">Cost</th>}
                <th className="num">Days</th>
                {access.canStaff && <th />}
              </tr>
            </thead>
            <tbody>
              {people.map((x) => {
                const state = personState(x, access.asOfDate);
                const replacedBy = people.find((y) => y.replacesId === x.id);
                const replacing = x.replacesId ? people.find((y) => y.id === x.replacesId) : undefined;
                if (mode.kind === 'edit' && mode.person.id === x.id)
                  return (
                    <tr key={x.id}>
                      <td colSpan={7}>
                        <PersonForm position={p} access={access} person={x} defaultStart={x.startDate} onDone={() => setMode({ kind: 'idle' })} />
                      </td>
                    </tr>
                  );
                if (mode.kind === 'leave' && mode.person.id === x.id)
                  return (
                    <tr key={x.id}>
                      <td colSpan={7}>
                        <DepartureForm person={x} asOfDate={access.asOfDate} onDone={() => setMode({ kind: 'idle' })} />
                      </td>
                    </tr>
                  );
                if (mode.kind === 'one-time' && mode.person.id === x.id)
                  return (
                    <tr key={x.id}>
                      <td colSpan={7}>
                        <OneTimeForm person={x} currency={access.currency} onDone={() => setMode({ kind: 'idle' })} />
                      </td>
                    </tr>
                  );
                if (mode.kind === 'remove' && mode.person.id === x.id)
                  return (
                    <tr key={x.id}>
                      <td colSpan={7}>
                        <DeleteWithReason
                          what={x.name}
                          path={`/programs/${programId}/team/people/${x.id}`}
                          version={x.version}
                          onDone={async () => {
                            setMode({ kind: 'idle' });
                            await refresh();
                          }}
                          onCancel={() => setMode({ kind: 'idle' })}
                        />
                      </td>
                    </tr>
                  );
                return (
                  <tr key={x.id}>
                    <td>
                      <strong>{x.name}</strong>
                      {x.status === 'Offer' && (
                        <span className="chip amber" style={{ marginLeft: 6 }}>
                          Offer
                        </span>
                      )}
                      {x.fte < 1 && (
                        <span className="chip" style={{ marginLeft: 6 }}>
                          {pct(x.fte, 0)} time
                        </span>
                      )}
                      {replacing && <div className="hint">replaces {replacing.name}</div>}
                      {x.movedIn && <div className="hint">moved from another position</div>}
                    </td>
                    <td className="nowrap">
                      {date(x.startDate)} – {x.endDate ? date(x.endDate) : <span className="hint">end of plan</span>}
                    </td>
                    <td>
                      {x.endReason ? (
                        <span className={`chip ${state === 'left' ? '' : 'amber'}`}>
                          {state === 'left' ? 'Left' : 'Leaving'}: {x.endReason}
                        </span>
                      ) : state === 'upcoming' ? (
                        <span className="chip blue">Starts {date(x.startDate)}</span>
                      ) : state === 'left' ? (
                        <span className="chip">Ended</span>
                      ) : (
                        <span className="chip good">Working</span>
                      )}
                      {replacedBy && <div className="hint">replaced by {replacedBy.name}</div>}
                    </td>
                    {access.canSeePay && (
                      <td className="num">
                        {x.payKnown ? (
                          p.employment === 'Employee' ? (
                            `${m(x.annualSalary ?? 0)} a year`
                          ) : (
                            `${m(x.dayCost ?? 0)} a day`
                          )
                        ) : (
                          <span className="hint" title="Costed at the position's budget until their pay is entered">
                            Budget
                          </span>
                        )}
                      </td>
                    )}
                    {access.canSeePay && (
                      <td className="num">
                        {m(x.cost ?? 0)}
                        {!!x.oneTime?.length && (
                          <div className="hint" title={x.oneTime.map((o) => `${o.name}: ${m(o.amount)}${o.actual !== null ? ' paid' : o.override !== null ? ' (set for this person)' : ''}`).join('\n')}>
                            incl. {m(x.oneTimeCost ?? 0)} one-time{x.oneTime.some((o) => o.actual !== null) ? ', paid' : x.oneTime.some((o) => o.override !== null) ? ', adjusted' : ''}
                          </div>
                        )}
                      </td>
                    )}
                    <td className="num">
                      {number(x.days)}
                      {x.unbilledDays > 0 && <div className="hint">{number(x.unbilledDays, 1)} not billed</div>}
                    </td>
                    {access.canStaff && (
                      <td>
                        <div className="action-bar" style={{ gap: 4 }}>
                          <button type="button" className="btn small" onClick={() => void forms.guard(() => setMode({ kind: 'edit', person: x }))}>
                            Edit
                          </button>
                          {access.canSeePay && !!x.oneTime?.length && (
                            <button type="button" className="btn small" onClick={() => void forms.guard(() => setMode({ kind: 'one-time', person: x }))}>
                              One-time costs
                            </button>
                          )}
                          {!x.endReason ? (
                            <button type="button" className="btn small" onClick={() => void forms.guard(() => setMode({ kind: 'leave', person: x }))}>
                              Record departure
                            </button>
                          ) : (
                            !replaced.has(x.id) &&
                            x.endReason !== 'End of role' && (
                              <button type="button" className="btn small" onClick={() => void forms.guard(() => setMode({ kind: 'add', replaces: x }))}>
                                Replace
                              </button>
                            )
                          )}
                          <button type="button" className="icon-btn" aria-label={`Remove ${x.name}`} onClick={() => void forms.guard(() => setMode({ kind: 'remove', person: x }))}>
                            ×
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <OpenSeats p={p} access={access} />

      {p.unbilledDays > 0 && <UnbilledDays p={p} canManage={access.canManage} pending={match.isPending} onMatch={(charge) => match.mutate(charge)} error={match.error} />}
    </div>
    </UnsavedScope>
  );
}

const maxDate = (a: string, b: string) => (a > b ? a : b);

const spanText = (x: TeamUnbilledSpan) => `${x.from === x.to ? date(x.from) : `${date(x.from)} – ${date(x.to)}`} (${number(x.days, 1)} day${x.days === 1 ? '' : 's'})`;

/**
 * People working where the plan has no seat for them. Two ways to settle it:
 * bill them (raise the plan), or record days in empty weeks as not charged
 * (they still cost money, as salaried staff are paid through a break).
 */
function UnbilledDays({ p, canManage, pending, onMatch, error }: { p: SeatPosition; canManage: boolean; pending: boolean; onMatch: (charge: boolean) => void; error: unknown }) {
  const spans = p.unbilledSpans ?? [];
  const unplanned = spans.filter((x) => x.kind === 'unplanned');
  const over = spans.filter((x) => x.kind === 'over');
  return (
    <div className="callout warn" role="status">
      <strong>{number(p.unbilledDays, 1)} person-days are worked or paid where the plan has no seat, so they are not billed.</strong> Their cost still counts.
      {!!unplanned.length && <div>Weeks with no planned headcount: {unplanned.map(spanText).join(', ')}.</div>}
      {!!over.length && <div>More people than planned seats: {over.map(spanText).join(', ')}.</div>}
      {canManage && (
        <div className="action-bar" style={{ marginTop: 8 }}>
          {!!unplanned.length && (
            <button type="button" className="btn small" onClick={() => onMatch(false)} disabled={pending} title="Adds the empty weeks to the plan with an uncharged window over them">
              Record as not charged
            </button>
          )}
          <button type="button" className="btn small" onClick={() => onMatch(true)} disabled={pending} title="Raises the plan to the people working, so the days are billed">
            Bill them: raise the plan
          </button>
        </div>
      )}
      {canManage && !!unplanned.length && (
        <p className="hint" style={{ margin: '6px 0 0' }}>
          Not charged suits a break the client doesn't pay for, such as a holiday shutdown: the days stay costed and appear under Charging as uncharged dates.
        </p>
      )}
      {!!error && <ErrorBox error={error} />}
    </div>
  );
}

/** Open seats ahead and when they are expected to be filled. Staffing can set the date. */
function OpenSeats({ p, access }: { p: SeatPosition; access: Access }) {
  const { programId } = useProgram();
  const refresh = useTeamRefresh();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(p.openSeatsFrom ?? p.opening?.expectedFrom ?? '');
  useUnsavedChanges(value, { baseline: p.openSeatsFrom ?? p.opening?.expectedFrom ?? '', enabled: editing });
  const id = useId();
  const save = useMutation({
    mutationFn: (openSeatsFrom: string | null) => api(`/programs/${programId}/team/positions/${p.id}/open-seats`, { method: 'PATCH', body: { openSeatsFrom, version: p.version } }),
    onSuccess: async () => {
      setEditing(false);
      await refresh();
    },
  });
  const o = p.opening;
  if (!o && !p.openSeatsFrom) return null;
  return (
    <div className="open-seats">
      {o ? (
        <p style={{ margin: '8px 0' }}>
          <strong>
            {number(o.seats, 1)} seat{o.seats === 1 ? '' : 's'} open
          </strong>{' '}
          from {date(o.neededFrom)}.{' '}
          {o.expectedFrom ? (
            <>
              Expected to be filled from <strong>{date(o.expectedFrom)}</strong>
              {p.openSeatsFrom ? ' (set by staffing)' : ''}; until then the seat earns and costs nothing.
            </>
          ) : (
            'Not expected to be filled before the plan ends.'
          )}{' '}
          {o.late && <span className="chip risk">Past its expected start</span>}{' '}
          {o.weeklyRevenuePerSeat !== undefined && o.weeklyRevenuePerSeat > 0 && <span className="hint">Each open seat costs {money(o.weeklyRevenuePerSeat, access.currency)} of revenue a week.</span>}
        </p>
      ) : (
        <p className="hint">Open seats expected from {date(p.openSeatsFrom!)}.</p>
      )}
      {access.canSeePay && !!p.openSeatHires?.some((h) => h.oneTime.length) && (
        <p className="hint" style={{ margin: '0 0 8px' }}>
          One-time costs forecast for new hires:{' '}
          {p.openSeatHires
            .filter((h) => h.oneTime.length)
            .map((h) => `${date(h.start)}${h.replacement ? ' (replacement)' : ''} ${money(h.oneTime.reduce((s, c) => s + c.amount, 0), access.currency, { compact: false })}`)
            .join(', ')}
          , at the budget salary. They move with the expected start, and are replaced by the person's own once they're added.
        </p>
      )}
      {access.canStaff &&
        (editing ? (
          <form
            className="toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              if (value) save.mutate(value);
            }}
          >
            <div className="form-field">
              <label htmlFor={id}>Expected start for open seats</label>
              <input id={id} type="date" value={value} onChange={(e) => setValue(e.target.value)} />
            </div>
            <button type="submit" className="btn primary small" disabled={!value || save.isPending} style={{ alignSelf: 'end' }}>
              Save
            </button>
            {p.openSeatsFrom && (
              <button type="button" className="btn small" onClick={() => save.mutate(null)} disabled={save.isPending} style={{ alignSelf: 'end' }}>
                Clear
              </button>
            )}
            <button type="button" className="btn small" onClick={() => setEditing(false)} style={{ alignSelf: 'end' }}>
              Cancel
            </button>
          </form>
        ) : (
          <button type="button" className="btn small" onClick={() => setEditing(true)}>
            Set expected start
          </button>
        ))}
      {save.error && <ErrorBox error={save.error} />}
    </div>
  );
}

function PersonForm({
  position,
  access,
  person,
  replaces,
  defaultStart,
  onDone,
}: {
  position: SeatPosition;
  access: Access;
  person?: TeamPerson;
  replaces?: TeamPerson;
  defaultStart: string;
  onDone: () => void;
}) {
  const { programId } = useProgram();
  const refresh = useTeamRefresh();
  const employee = position.employment === 'Employee';
  const [f, setF] = useState({
    name: person?.name ?? '',
    status: person?.status ?? 'Confirmed',
    startDate: person?.startDate ?? defaultStart,
    endDate: person?.endDate ?? '',
    pay: person ? String((employee ? person.annualSalary : person.dayCost) || '') : '',
    benefits: person?.benefits !== null && person?.benefits !== undefined ? String(Math.round(person.benefits * 1000) / 10) : '',
    time: String(Math.round((person?.fte ?? 1) * 1000) / 10),
    movedIn: person?.movedIn ?? false,
    note: person?.note ?? '',
  });
  const time = parseNum(f.time);
  const pay = parseNum(f.pay || '0');
  const benefits = f.benefits.trim() ? parseNum(f.benefits) : null;
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name.trim(),
        status: f.status,
        startDate: f.startDate,
        endDate: f.endDate || null,
        fte: (time ?? 100) / 100,
        movedIn: f.movedIn,
        note: f.note.trim(),
        ...(access.canSeePay ? { [employee ? 'annualSalary' : 'dayCost']: pay ?? 0, benefits: benefits === null ? null : benefits / 100 } : {}),
      };
      return person
        ? api(`/programs/${programId}/team/people/${person.id}`, { method: 'PATCH', body: { ...body, version: person.version } })
        : api(`/programs/${programId}/team/people`, { method: 'POST', body: { ...body, positionId: position.id, replacesId: replaces?.id ?? null } });
    },
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  const set = (k: Exclude<keyof typeof f, 'movedIn'>) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const { dirty } = useUnsavedChanges(f);
  const valid =
    f.name.trim() && f.startDate && (!f.endDate || f.endDate >= f.startDate) && pay !== null && (f.benefits.trim() === '' || benefits !== null) && time !== null && time > 0 && time <= 100;
  const budget = employee ? position.annualSalary : position.dayCost;
  const overBudget = access.canSeePay && pay && budget ? pay - budget : 0;
  return (
    <form
      className="inline-form"
      aria-label={person ? `Edit ${person.name}` : replaces ? `Replace ${replaces.name}` : `Fill a seat on ${position.title}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate();
      }}
    >
      {replaces && (
        <p className="hint" style={{ marginTop: 0 }}>
          Replacing {replaces.name}, who left on {date(replaces.lastDay ?? replaces.startDate)}.
        </p>
      )}
      <div className="form-grid">
        <F label="Name">{(id) => <input id={id} value={f.name} onChange={set('name')} required maxLength={200} autoFocus />}</F>
        <F label="Status" hint="An accepted offer counts as filled">
          {(id) => (
            <select id={id} value={f.status} onChange={set('status')}>
              <option value="Confirmed">Confirmed</option>
              <option value="Offer">Offer accepted</option>
            </select>
          )}
        </F>
        <F label="Start date">{(id) => <input id={id} type="date" value={f.startDate} onChange={set('startDate')} required />}</F>
        <F label="End date" hint="Blank = to the end of the plan">
          {(id) => <input id={id} type="date" value={f.endDate} onChange={set('endDate')} />}
        </F>
        {access.canSeePay && (
          <F
            label={employee ? `Annual salary (${access.currency})` : `Day cost (${access.currency})`}
            hint={
              budget ? (
                <>
                  Budget {money(budget, access.currency, { compact: false })}
                  {overBudget > 0 && (
                    <span className="chip risk" style={{ marginLeft: 6 }}>
                      {money(overBudget, access.currency, { compact: false })} over
                    </span>
                  )}
                  . Blank = use the budget until known
                </>
              ) : (
                'Blank = use the budget until known'
              )
            }
          >
            {(id) => <input id={id} inputMode="decimal" value={f.pay} onChange={set('pay')} />}
          </F>
        )}
        {access.canSeePay && employee && (
          <F label="Benefits (%)" hint="Blank = the position's assumption">
            {(id) => <input id={id} inputMode="decimal" value={f.benefits} onChange={set('benefits')} style={{ width: 100 }} />}
          </F>
        )}
        <F label="Time (%)" hint="100 = full time. Part time fills part of a seat and is paid and billed for that share">
          {(id) => <input id={id} inputMode="decimal" value={f.time} onChange={set('time')} style={{ width: 100 }} />}
        </F>
        <F label="Note">{(id) => <input id={id} value={f.note} onChange={set('note')} maxLength={1000} />}</F>
      </div>
      <label className="check-row" style={{ margin: '8px 0' }}>
        <input type="checkbox" checked={f.movedIn} onChange={(e) => setF({ ...f, movedIn: e.target.checked })} /> Moved from another position on the program (already onboarded, so no one-time costs)
      </label>
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar">
        <button type="submit" className="btn primary small" disabled={!valid || save.isPending}>
          {person ? 'Save' : 'Add to seat'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

/** A person's one-time costs: the rule's forecast, their own amount, and what was paid. */
function OneTimeForm({ person, currency, onDone }: { person: TeamPerson; currency: string; onDone: () => void }) {
  const { programId } = useProgram();
  const refresh = useTeamRefresh();
  const costs = person.oneTime ?? [];
  const text = (v: number | null) => (v === null ? '' : String(v));
  const firstMonth = (c: TeamOneTimeCost) => Object.keys(c.months).sort()[0] ?? person.startDate.slice(0, 7);
  const [f, setF] = useState(() =>
    Object.fromEntries(costs.map((c) => [c.ruleId, { amount: text(c.override), actual: text(c.actual), actualMonth: c.actual !== null ? firstMonth(c) : '' }])),
  );
  const { dirty } = useUnsavedChanges(f);
  const parsed = costs.map((c) => {
    const v = f[c.ruleId]!;
    return { c, amount: v.amount.trim() ? parseNum(v.amount) : null, actual: v.actual.trim() ? parseNum(v.actual) : null, actualMonth: v.actualMonth || null, v };
  });
  const valid = parsed.every((x) => (!x.v.amount.trim() || (x.amount !== null && x.amount >= 0)) && (!x.v.actual.trim() || (x.actual !== null && x.actual >= 0)));
  const save = useMutation({
    mutationFn: async () => {
      for (const x of parsed) {
        if (x.amount === x.c.override && x.actual === x.c.actual && (x.actual === null || x.actualMonth === firstMonth(x.c))) continue;
        await api(`/programs/${programId}/team/people/${person.id}/one-time/${x.c.ruleId}`, {
          method: 'POST',
          body: { amount: x.amount, actual: x.actual, actualMonth: x.actual === null ? null : x.actualMonth },
        });
      }
    },
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  const m = (v: number) => money(v, currency, { compact: false });
  const setRow = (ruleId: string, k: 'amount' | 'actual' | 'actualMonth', value: string) => setF({ ...f, [ruleId]: { ...f[ruleId]!, [k]: value } });
  return (
    <form
      className="inline-form"
      aria-label={`One-time costs for ${person.name}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate();
      }}
    >
      <p className="hint" style={{ marginTop: 0 }}>
        {person.name}'s one-time costs. Set an amount when they need more or less than the rule (a visa and relocation, or a local hire), and record what was paid once it is.
      </p>
      <table className="data compact">
        <thead>
          <tr>
            <th>Cost</th>
            <th className="num">From the rule</th>
            <th>Amount for {person.name}</th>
            <th>Paid</th>
            <th>Month paid</th>
          </tr>
        </thead>
        <tbody>
          {parsed.map(({ c, v }) => (
            <tr key={c.ruleId}>
              <td>
                <strong>{c.name}</strong>
                <div className="hint">Due {Object.keys(c.months).sort().map((k) => month(k)).join(', ')}</div>
              </td>
              <td className="num">
                {m(c.forecast)}
                {c.budget && <div className="hint">at the budget salary</div>}
              </td>
              <td>
                <input aria-label={`${c.name} amount for ${person.name}`} inputMode="decimal" value={v.amount} placeholder="Rule's amount" onChange={(e) => setRow(c.ruleId, 'amount', e.target.value)} style={{ width: 130 }} />
              </td>
              <td>
                <input aria-label={`${c.name} paid for ${person.name}`} inputMode="decimal" value={v.actual} placeholder="Not yet" onChange={(e) => setRow(c.ruleId, 'actual', e.target.value)} style={{ width: 130 }} />
              </td>
              <td>
                <input
                  aria-label={`Month ${c.name} was paid`}
                  type="month"
                  value={v.actualMonth || (v.actual.trim() ? firstMonth(c) : '')}
                  disabled={!v.actual.trim()}
                  onChange={(e) => setRow(c.ruleId, 'actualMonth', e.target.value)}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar">
        <button type="submit" className="btn primary small" disabled={!valid || !dirty || save.isPending}>
          Save
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

function DepartureForm({ person, asOfDate, onDone }: { person: TeamPerson; asOfDate: string; onDone: () => void }) {
  const { programId } = useProgram();
  const refresh = useTeamRefresh();
  const [endDate, setEndDate] = useState(person.endDate ?? maxDate(asOfDate, person.startDate));
  const [reason, setReason] = useState<Exclude<TeamEndReason, ''>>('Resigned');
  const [bonus, setBonus] = useState<'default' | 'keep' | 'forfeit'>('default');
  const { dirty } = useUnsavedChanges({ endDate, reason, bonus });
  const ids = { d: useId(), r: useId(), b: useId() };
  const save = useMutation({
    mutationFn: () =>
      api(`/programs/${programId}/team/people/${person.id}/departure`, {
        method: 'POST',
        body: { endDate, endReason: reason, keepBonus: bonus === 'default' ? null : bonus === 'keep', version: person.version },
      }),
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  const forfeitsByDefault = reason === 'Resigned' || reason === 'Terminated';
  return (
    <form
      className="inline-form"
      aria-label={`Record ${person.name} leaving`}
      onSubmit={(e) => {
        e.preventDefault();
        if (endDate >= person.startDate) save.mutate();
      }}
    >
      <div className="form-grid">
        <div className="form-field">
          <label htmlFor={ids.d}>Last day</label>
          <input id={ids.d} type="date" value={endDate} min={person.startDate} onChange={(e) => setEndDate(e.target.value)} required />
        </div>
        <div className="form-field">
          <label htmlFor={ids.r}>Reason</label>
          <select id={ids.r} value={reason} onChange={(e) => setReason(e.target.value as typeof reason)}>
            {TEAM_END_REASONS.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor={ids.b}>Bonus</label>
          <select id={ids.b} value={bonus} onChange={(e) => setBonus(e.target.value as typeof bonus)} style={{ minWidth: 280 }}>
            <option value="default">{forfeitsByDefault ? 'Forfeited (usual for this reason)' : 'Paid (usual for this reason)'}</option>
            <option value="keep">Paid</option>
            <option value="forfeit">Forfeited</option>
          </select>
        </div>
      </div>
      <p className="hint">
        {reason === 'End of role'
          ? 'The seat closes as planned; no replacement is expected.'
          : 'From the next day the seat is open. It earns and costs nothing until a replacement starts, or until the time to fill has passed.'}
      </p>
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar">
        <button type="submit" className="btn primary small" disabled={save.isPending || endDate < person.startDate}>
          Record departure
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

// --------------------------------------------------------------- staffing tab

/**
 * The recruiting queue and everyone in a seat, without rates, revenue or
 * margin. HR's main screen; the Director's view of what vacancies cost.
 */
export function Staffing() {
  const { programId } = useProgram();
  const staffing = useQuery({
    queryKey: ['team-staffing', programId],
    queryFn: () => api<TeamStaffing>(`/programs/${programId}/team/staffing`),
    placeholderData: (prev) => prev,
  });
  const [open, setOpen] = useState<string | null>(null);
  const [filling, setFilling] = useState<string | null>(null);
  const [area, setArea] = useState('');
  const openRow = useDiscardGuard();
  const fillRow = useDiscardGuard();
  const areaId = useId();
  if (staffing.error) return <ErrorBox error={staffing.error} />;
  if (!staffing.data) return <Skeletons count={3} />;
  const s = staffing.data;
  const access: Access = { currency: s.currency, asOfDate: s.asOfDate, canStaff: s.canStaff, canManage: s.canManage, canSeePay: s.canSeePay };
  const m = (v: number) => money(v, s.currency, { compact: false });
  const all = s.positions.flatMap((p) => p.people);
  const filled = s.positions.reduce((n, p) => n + (p.seats?.filled ?? 0), 0);
  const planned = s.positions.reduce((n, p) => n + (p.seats?.planned ?? 0), 0);
  const late = s.openings.filter((o) => o.late).length;
  const areas = [...new Set(s.positions.map((p) => p.area))];
  const shown = s.positions.filter((p) => !area || p.area === area);
  const weeklyAtRisk = s.openings.reduce((t, o) => t + (o.weeklyRevenuePerSeat ?? 0) * o.seats, 0);

  return (
    <>
      <section className="grid-4" aria-label="Staffing totals">
        <Kpi label="Seats filled" value={`${number(filled, 1)} of ${number(planned, 1)}`} note={`as of ${date(s.asOfDate)}, or when each position starts`} small />
        <Kpi
          label="Open seats ahead"
          value={number(
            s.openings.reduce((t, o) => t + o.seats, 0),
            1,
          )}
          note={`across ${number(s.openings.length)} positions`}
          small
        />
        <Kpi label="Past expected start" value={number(late)} note={`positions; time to fill is ${number(s.timeToFillWeeks)} weeks`} small />
        {weeklyAtRisk > 0 ? (
          <Kpi label="Revenue in open seats" value={money(weeklyAtRisk, s.currency)} note="a week, while they stay open" small />
        ) : (
          <Kpi label="People" value={number(all.length)} note={`${number(all.filter((x) => x.status === 'Offer').length)} offers accepted`} small />
        )}
      </section>

      <section className="card" aria-label="Open seats">
        <h2 className="mini-head" style={{ marginTop: 0 }}>
          Open seats
        </h2>
        {!s.openings.length ? (
          <p className="empty">Every planned seat ahead has someone in it.</p>
        ) : (
          <div className="table-wrap">
            <table className="data compact">
              <thead>
                <tr>
                  <th>Position</th>
                  <th>Workstream</th>
                  <th className="num">Seats</th>
                  <th>Needed from</th>
                  <th>Expected from</th>
                  {s.canSeePay && <th className="num">Budget pay</th>}
                  {s.openings.some((o) => o.weeklyRevenuePerSeat !== undefined) && <th className="num">Revenue a week</th>}
                  <th />
                </tr>
              </thead>
              <tbody>
                {s.openings.map((o) => {
                  const pos = s.positions.find((p) => p.id === o.positionId);
                  return (
                    <Fragment key={o.positionId}>
                      <tr>
                        <td>
                          {o.title} <span className="hint mono">{o.code}</span>
                        </td>
                        <td>{o.area}</td>
                        <td className="num">{number(o.seats, 1)}</td>
                        <td className="nowrap">{date(o.neededFrom)}</td>
                        <td className="nowrap">
                          {o.expectedFrom ? date(o.expectedFrom) : <span className="hint">after the plan</span>} {o.late && <span className="chip risk">Late</span>}
                        </td>
                        {s.canSeePay && (
                          <td className="num">
                            {o.employment === 'Contractor' ? (
                              o.dayCost ? (
                                `${m(o.dayCost)} a day`
                              ) : (
                                <span className="hint">none</span>
                              )
                            ) : o.annualSalary ? (
                              m(o.annualSalary)
                            ) : (
                              <span className="hint">none, estimated</span>
                            )}
                          </td>
                        )}
                        {o.weeklyRevenuePerSeat !== undefined && <td className="num">{money(o.weeklyRevenuePerSeat * o.seats, s.currency)}</td>}
                        <td>
                          <button type="button" className="btn small" aria-expanded={filling === o.positionId} onClick={() => void fillRow.guard(() => setFilling(filling === o.positionId ? null : o.positionId))}>
                            {filling === o.positionId ? 'Close' : s.canStaff ? 'Fill seat' : 'People'}
                          </button>
                        </td>
                      </tr>
                      {filling === o.positionId && pos && (
                        <tr className="detail-row">
                          <td colSpan={8}>
                            <UnsavedScope scope={fillRow.scope}>
                              <PeoplePanel p={pos} access={access} />
                            </UnsavedScope>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" aria-label="People by position">
        <div className="toolbar">
          <h2 className="mini-head" style={{ margin: 0, alignSelf: 'center' }}>
            People by position
          </h2>
          <div className="form-field" style={{ flex: '0 1 240px', marginLeft: 'auto' }}>
            <label htmlFor={areaId}>Workstream</label>
            <select id={areaId} value={area} onChange={(e) => void openRow.guard(() => setArea(e.target.value))}>
              <option value="">All</option>
              {areas.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </div>
        </div>
        {!shown.length ? (
          <p className="empty">No positions on the team plan yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="data compact">
              <thead>
                <tr>
                  <th>Position</th>
                  <th>Workstream</th>
                  <th>Seats today</th>
                  <th>People</th>
                  <th>Plan</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((p) => {
                  const isOpen = open === p.id;
                  return (
                    <Fragment key={p.id}>
                      <tr className={`clickable${isOpen ? ' open' : ''}`} onClick={() => void openRow.guard(() => setOpen(isOpen ? null : p.id))}>
                        <td>
                          <button type="button" className="link-button" aria-expanded={isOpen} onClick={(e) => (e.stopPropagation(), void openRow.guard(() => setOpen(isOpen ? null : p.id)))}>
                            {p.title}
                          </button>
                          <span className="hint mono"> {p.code}</span>
                        </td>
                        <td>{p.area}</td>
                        <td>
                          <SeatChip seats={p.seats} late={p.opening?.late} />
                        </td>
                        <td>{p.people.map((x) => x.name).join(', ') || <span className="hint">none yet</span>}</td>
                        <td className="nowrap">{p.firstDay && p.lastDay ? `${date(p.firstDay)} – ${date(p.lastDay)}` : '–'}</td>
                      </tr>
                      {isOpen && (
                        <tr className="detail-row">
                          <td colSpan={5}>
                            <UnsavedScope scope={openRow.scope}>
                              <PeoplePanel p={p} access={access} />
                            </UnsavedScope>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
