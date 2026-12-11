// One-time team costs: rules for costs paid once per new person in a seat,
// such as onboarding (recruiting, visas, relocation) or IT equipment. Each
// person picks them up on their start date, and each open seat on its
// expected start; staffing can override a person's amount or record what
// was paid. Rules need team.manage; totals are shown to cost roles.

import { useMutation, useQuery } from '@tanstack/react-query';
import { Fragment, useId, useState, type ReactNode } from 'react';
import { api, type AssumptionRow, type TeamOneTimeBasis, type TeamOneTimeRule, type TeamOneTimeScope, type TeamPlan } from '../api';
import { DeleteWithReason } from '../components/LineEditing';
import { useProgram } from '../components/Shell';
import { UnsavedNote, UnsavedScope, useDiscardGuard, useUnsavedChanges } from '../components/Unsaved';
import { ErrorBox, Kpi } from '../components/ui';
import { money, month, number, pct } from '../format';
import { oneTimeByMonth, ruleTiming } from '../team-plan-view';
import { useTeamRefresh } from './TeamPeople';

const SCOPES: [TeamOneTimeScope, string][] = [
  ['Employees', 'Employees'],
  ['Contractors', 'Contractors'],
  ['All', 'Everyone'],
  ['Positions', 'Picked positions'],
];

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

function useAssumptions(programId: string) {
  return useQuery({
    queryKey: ['assumptions', programId],
    queryFn: () => api<AssumptionRow[]>(`/programs/${programId}/assumptions`),
  });
}

export function OneTimeCosts({ team }: { team: TeamPlan }) {
  const { programId } = useProgram();
  const assumptions = useAssumptions(programId);
  const valueOf = (key: string) => assumptions.data?.find((a) => a.key === key)?.active?.value;
  const m = (v: number) => money(v, team.currency);
  const [mode, setMode] = useState<{ kind: 'idle' } | { kind: 'add' } | { kind: 'edit'; rule: TeamOneTimeRule } | { kind: 'remove'; rule: TeamOneTimeRule }>({ kind: 'idle' });
  const forms = useDiscardGuard();
  const refresh = useTeamRefresh();
  const [area, setArea] = useState('');
  const areaId = useId();
  const { rules } = team.oneTime;
  const total = team.totals.oneTimeCost;
  const rows = oneTimeByMonth(team.oneTime.byArea, area);
  const areas = Object.keys(team.oneTime.byArea).sort();
  const valueText = (r: TeamOneTimeRule) => {
    const v = valueOf(r.assumptionKey);
    if (v === undefined) return r.assumptionKey;
    return r.basis === 'Salary %' ? `${pct(v)} of salary` : `${money(v, team.currency, { compact: false })} per person`;
  };

  return (
    <UnsavedScope scope={forms.scope}>
      <section className="grid-4" aria-label="One-time cost totals">
        <Kpi label="One-time team costs" value={m(total)} note="Not billed to the client, so they lower GP" small />
        <Kpi label="Paid so far" value={m(team.oneTime.actual)} note="Recorded as actuals against people" small />
        <Kpi label="People" value={number(Math.max(0, ...rules.map((r) => r.people)))} note="Entered in seats and picking up a cost" small />
        <Kpi label="Open seats" value={number(Math.max(0, ...rules.map((r) => r.openSeats)))} note="Forecast hires not entered yet" small />
      </section>

      <section className="card" aria-label="One-time cost rules">
        <div className="toolbar" style={{ alignItems: 'center' }}>
          <h2 className="mini-head" style={{ margin: 0 }}>
            Costs per new person
          </h2>
          {team.canManage && mode.kind === 'idle' && (
            <button type="button" className="btn primary small" onClick={() => void forms.guard(() => setMode({ kind: 'add' }))}>
              Add a one-time cost
            </button>
          )}
        </div>
        <p className="hint" style={{ marginTop: 4 }}>
          Each person picks these up on their start date and each open seat on its expected start, at the person's own salary or the position's budget. A person who moved in from another position
          doesn't. Override a person's amount, or record what was paid, under People and open seats.
        </p>
        {mode.kind === 'add' && <RuleForm team={team} assumptions={assumptions.data ?? []} onDone={() => setMode({ kind: 'idle' })} />}
        {!rules.length ? (
          mode.kind !== 'add' && <p className="empty">No one-time costs yet. Add onboarding or equipment costs that come with each hire.</p>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Cost</th>
                  <th>Amount</th>
                  <th>When</th>
                  <th>Applies to</th>
                  <th className="num">People</th>
                  <th className="num">Open seats</th>
                  <th className="num">Total</th>
                  {team.canManage && <th />}
                </tr>
              </thead>
              <tbody>
                {rules.map((r) => (
                  <Fragment key={r.id}>
                    {mode.kind === 'edit' && mode.rule.id === r.id ? (
                      <tr>
                        <td colSpan={8}>
                          <RuleForm team={team} assumptions={assumptions.data ?? []} rule={r} onDone={() => setMode({ kind: 'idle' })} />
                        </td>
                      </tr>
                    ) : mode.kind === 'remove' && mode.rule.id === r.id ? (
                      <tr>
                        <td colSpan={8}>
                          <DeleteWithReason
                            what={r.name}
                            path={`/programs/${programId}/team/one-time-rules/${r.id}`}
                            version={r.version}
                            onDone={async () => {
                              setMode({ kind: 'idle' });
                              await refresh();
                            }}
                            onCancel={() => setMode({ kind: 'idle' })}
                          />
                        </td>
                      </tr>
                    ) : (
                      <tr>
                        <td>
                          <strong>{r.name}</strong>
                          {r.note && <div className="hint">{r.note}</div>}
                        </td>
                        <td>
                          {valueText(r)}
                          <div className="hint">Assumption {r.assumptionKey}</div>
                        </td>
                        <td>{ruleTiming(r.offsetMonths, r.spreadMonths)}</td>
                        <td>
                          {r.appliesTo === 'Positions'
                            ? `${number(r.positionIds.length)} position${r.positionIds.length === 1 ? '' : 's'}`
                            : SCOPES.find(([k]) => k === r.appliesTo)?.[1]}
                          <div className="hint">{r.everyNewPerson ? 'Every new person, replacements too' : 'First hire in a seat only'}</div>
                        </td>
                        <td className="num">{number(r.people)}</td>
                        <td className="num">{number(r.openSeats)}</td>
                        <td className="num">{m(r.total)}</td>
                        {team.canManage && (
                          <td>
                            <div className="action-bar" style={{ gap: 4 }}>
                              <button type="button" className="btn small" onClick={() => void forms.guard(() => setMode({ kind: 'edit', rule: r }))}>
                                Edit
                              </button>
                              <button type="button" className="icon-btn" aria-label={`Remove ${r.name}`} onClick={() => void forms.guard(() => setMode({ kind: 'remove', rule: r }))}>
                                ×
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {rules.length > 0 && (
        <section className="card" aria-label="One-time costs by month">
          <div className="toolbar">
            <h2 className="mini-head" style={{ margin: 0, alignSelf: 'end' }}>
              By month
            </h2>
            <div className="form-field" style={{ flex: '0 1 260px' }}>
              <label htmlFor={areaId}>Workstream</label>
              <select id={areaId} value={area} onChange={(e) => setArea(e.target.value)}>
                <option value="">All</option>
                {areas.map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            </div>
          </div>
          {!rows.length ? (
            <p className="empty">Nothing falls due yet: no one is in a seat or forecast to start.</p>
          ) : (
            <div className="table-wrap">
              <table className="data compact">
                <thead>
                  <tr>
                    <th>Month</th>
                    {rules.map((r) => (
                      <th key={r.id} className="num">
                        {r.name}
                      </th>
                    ))}
                    <th className="num">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.month}>
                      <td>{month(row.month)}</td>
                      {rules.map((r) => (
                        <td key={r.id} className="num">
                          {row.byRule[r.id] ? m(row.byRule[r.id]!) : '–'}
                        </td>
                      ))}
                      <td className="num">
                        <strong>{m(row.total)}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </UnsavedScope>
  );
}

function RuleForm({ team, assumptions, rule, onDone }: { team: TeamPlan; assumptions: AssumptionRow[]; rule?: TeamOneTimeRule; onDone: () => void }) {
  const { programId } = useProgram();
  const refresh = useTeamRefresh();
  const [f, setF] = useState({
    name: rule?.name ?? '',
    basis: (rule?.basis ?? 'Salary %') as TeamOneTimeBasis,
    assumptionKey: rule?.assumptionKey ?? '',
    offsetMonths: String(rule?.offsetMonths ?? 0),
    spreadMonths: String(rule?.spreadMonths ?? 1),
    appliesTo: (rule?.appliesTo ?? 'Employees') as TeamOneTimeScope,
    positionIds: rule?.positionIds ?? [],
    everyNewPerson: rule?.everyNewPerson ?? true,
    note: rule?.note ?? '',
  });
  const { dirty } = useUnsavedChanges(f);
  const offset = Number.parseInt(f.offsetMonths, 10);
  const spread = Number.parseInt(f.spreadMonths, 10);
  const keys = assumptions.filter((a) => a.active || a.proposed);
  const chosen = keys.find((a) => a.key === f.assumptionKey);
  const value = chosen?.active?.value ?? chosen?.proposed?.value;
  const valid = f.name.trim() && f.assumptionKey && Number.isFinite(offset) && Number.isFinite(spread) && spread >= 1 && (f.appliesTo !== 'Positions' || f.positionIds.length > 0);
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, name: f.name.trim(), note: f.note.trim(), offsetMonths: offset, spreadMonths: spread, positionIds: f.appliesTo === 'Positions' ? f.positionIds : [] };
      return rule
        ? api(`/programs/${programId}/team/one-time-rules/${rule.id}`, { method: 'PATCH', body: { ...body, version: rule.version } })
        : api(`/programs/${programId}/team/one-time-rules`, { method: 'POST', body });
    },
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  const set = (k: 'name' | 'assumptionKey' | 'offsetMonths' | 'spreadMonths' | 'note') => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <form
      className="inline-form"
      aria-label={rule ? `Edit ${rule.name}` : 'Add a one-time cost'}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate();
      }}
    >
      <div className="form-grid">
        <F label="Name" hint="For example Onboarding, or IT equipment">
          {(id) => <input id={id} value={f.name} onChange={set('name')} required maxLength={120} autoFocus />}
        </F>
        <F label="Worked out as">
          {(id) => (
            <select id={id} value={f.basis} onChange={(e) => setF({ ...f, basis: e.target.value as TeamOneTimeBasis })}>
              <option value="Salary %">% of annual salary</option>
              <option value="Per person">Amount per person</option>
            </select>
          )}
        </F>
        <F
          label="Value from assumption"
          hint={
            value !== undefined
              ? f.basis === 'Salary %'
                ? `${pct(value)} of salary${value > 1 ? '. Over 100%: is the assumption a fraction?' : ''}`
                : `${money(value, team.currency, { compact: false })} per person`
              : f.basis === 'Salary %'
                ? 'A fraction, such as 0.15 for 15%. Add it under Assumptions to preview and adopt changes'
                : 'An amount per person. Add it under Assumptions to preview and adopt changes'
          }
        >
          {(id) => (
            <select id={id} value={f.assumptionKey} onChange={set('assumptionKey')} required>
              <option value="">Choose…</option>
              {keys.map((a) => (
                <option key={a.key} value={a.key}>
                  {a.key}
                  {(a.active ?? a.proposed)?.description ? ` – ${(a.active ?? a.proposed)!.description}` : ''}
                </option>
              ))}
            </select>
          )}
        </F>
        <F label="Months from start" hint="0 = the start month; −1 = the month before">
          {(id) => <input id={id} inputMode="numeric" value={f.offsetMonths} onChange={set('offsetMonths')} style={{ width: 90 }} />}
        </F>
        <F label="Spread over (months)">{(id) => <input id={id} inputMode="numeric" value={f.spreadMonths} onChange={set('spreadMonths')} style={{ width: 90 }} />}</F>
        <F label="Applies to" hint={f.basis === 'Salary %' && f.appliesTo !== 'Employees' ? 'Contractors use day cost × working days per year as salary' : undefined}>
          {(id) => (
            <select id={id} value={f.appliesTo} onChange={(e) => setF({ ...f, appliesTo: e.target.value as TeamOneTimeScope })}>
              {SCOPES.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          )}
        </F>
        <F label="Note">{(id) => <input id={id} value={f.note} onChange={set('note')} maxLength={1000} />}</F>
      </div>
      <label className="check-row" style={{ margin: '8px 0' }}>
        <input type="checkbox" checked={f.everyNewPerson} onChange={(e) => setF({ ...f, everyNewPerson: e.target.checked })} /> Every new person, including people who replace someone who left
      </label>
      {f.appliesTo === 'Positions' && (
        <fieldset className="sub-fieldset">
          <legend>Positions</legend>
          <div className="check-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 6 }}>
            {team.positions.map((p) => (
              <label key={p.id} className="check-row">
                <input
                  type="checkbox"
                  checked={f.positionIds.includes(p.id)}
                  onChange={(e) => setF({ ...f, positionIds: e.target.checked ? [...f.positionIds, p.id] : f.positionIds.filter((x) => x !== p.id) })}
                />{' '}
                {p.code} {p.title} <span className="hint">{p.area}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar">
        <button type="submit" className="btn primary small" disabled={!valid || save.isPending}>
          {rule ? 'Save' : 'Add'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}
