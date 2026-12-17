// The program team plan: positions with a weekly headcount, costed from pay
// and charged at client day rates. Individual pay shows only with pay.view;
// changes need team.manage. A staffing sheet laid out as a weekly grid can
// be imported. A position picks its workstream from the Workstreams list and
// its charge-out role from the catalog's Labor items; its code is given by the
// app. Each workstream's team has one tier, moved by its steps.

import { EMPLOYMENT_TYPES } from '@rolling-forecast/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Fragment, useId, useMemo, useState, type ReactNode } from 'react';
import { AssumptionSelect } from '../components/AssumptionSelect';
import { api, upload, type AssumptionRow, type CatalogItem, type SheetWorkstream, type TeamActual, type TeamPlan, type TeamPosition, type TeamSheet, type TeamStaffing } from '../api';
import { TierChip } from '../components/Maturity';
import { TeamMaturity } from '../components/TeamMaturity';
import { listChoices } from '../lines-view';
import { DeleteWithReason } from '../components/LineEditing';
import { UnsavedNote, UnsavedScope, useDiscardGuard, useLeaveWithoutAsking, useUnsavedChanges } from '../components/Unsaved';
import { PreviewToggle, useProgram } from '../components/Shell';
import { ErrorBox, Kpi, Skeletons } from '../components/ui';
import { date, money, month, number, pct, rateStatusLabel } from '../format';
import { FORECAST_KEYS, useCatalog, useReference } from '../queries';
import { pickable } from '../rate-cards-view';
import { teamRoute, type TeamTab } from '../router';
import { OneTimeCosts } from './TeamOneTime';
import { PeoplePanel, SeatChip, Staffing } from './TeamPeople';
import { averageHeadcount, chargeRule, chargeRoles, editingWeeks, fillWeeks, matchRole, monthSpan, tidyCase, weeksByMonth } from '../team-plan-view';

const KEYS = ['team', 'team-staffing', 'team-actuals', ...FORECAST_KEYS, 'snapshots'];

function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all(KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

function F({ label, wide, hint, children }: { label: string; wide?: boolean; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className={`form-field${wide ? ' wide' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

const parseNum = (s: string) => {
  const n = Number(s.replace(/[,\s]/g, ''));
  return s.trim() !== '' && Number.isFinite(n) ? n : null;
};

function useTeam(programId: string, preview: boolean, enabled: boolean) {
  return useQuery({
    queryKey: ['team', programId, preview],
    queryFn: () => api<TeamPlan>(`/programs/${programId}/team${preview ? '?set=preview' : ''}`),
    placeholderData: (prev) => prev,
    enabled,
  });
}

export function TeamPlanPage() {
  const { programId, preview, can } = useProgram();
  const seesPlan = can('costs.view');
  const seesPeople = can('team.people.view') || can('team.staff');
  const { tab = seesPlan ? 'plan' : 'people' } = teamRoute.useSearch();
  const navigate = useNavigate();
  const team = useTeam(programId, preview, seesPlan);
  const tabs: [TeamTab, string, boolean][] = [
    ['plan', 'Plan', seesPlan],
    ['people', 'People and open seats', seesPeople],
    ['one-time', 'One-time costs', seesPlan],
    ['actuals', 'Actuals', can('pay.view') && seesPeople],
    ['import', 'Import a sheet', can('team.manage')],
  ];
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Team plan</h1>
          <p className="sub">
            The people engaged on the program over time, costed from pay and charged at client day rates. Each workstream's team is one forecast line. Staff who work at a single venue belong on that
            venue's lines.
          </p>
        </div>
        <PreviewToggle proposals={0} />
      </header>
      <div className="tabs" role="tablist" aria-label="Team plan" style={{ maxWidth: 720 }}>
        {tabs
          .filter(([, , show]) => show)
          .map(([k, l]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() =>
                navigate({
                  to: '.',
                  search: (s: Record<string, unknown>) => ({ ...s, tab: k }),
                })
              }
            >
              {l}
            </button>
          ))}
      </div>
      {tab === 'people' && seesPeople ? (
        <Staffing />
      ) : tab === 'actuals' && can('pay.view') && seesPeople ? (
        <Actuals />
      ) : !seesPlan ? (
        <p className="empty">The team plan's rates and revenue are visible to cost roles. Use People and open seats to staff it.</p>
      ) : team.error ? (
        <ErrorBox error={team.error} />
      ) : !team.data ? (
        <Skeletons count={4} />
      ) : tab === 'one-time' ? (
        <OneTimeCosts team={team.data} />
      ) : tab === 'import' && can('team.manage') ? (
        <ImportSheet
          team={team.data}
          onDone={() =>
            navigate({
              to: '.',
              search: (s: Record<string, unknown>) => ({
                ...s,
                tab: 'plan' as TeamTab,
              }),
            })
          }
        />
      ) : (
        <Plan team={team.data} />
      )}
    </>
  );
}

// ------------------------------------------------------------------- plan

function Plan({ team }: { team: TeamPlan }) {
  const { programId } = useProgram();
  const m = (v: number) => money(v, team.currency);
  const [area, setArea] = useState('');
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const openRow = useDiscardGuard();
  const newForm = useDiscardGuard();
  const areaId = useId();
  const t = team.totals;
  const shown = team.positions.filter((p) => !area || p.area === area);
  const months = monthSpan(team.positions.flatMap((p) => Object.keys(p.months).filter((k) => (p.months[k]?.days ?? 0) > 0)));
  const peak = Math.max(1, ...team.positions.flatMap((p) => months.map((k) => averageHeadcount(p.months[k]?.days ?? 0, k, team.settings.daysPerWeek))));
  const groups = [...new Set(shown.map((p) => p.area))];
  const cols = (team.canSeePay ? 6 : 4) + (team.canSeePeople ? 1 : 0);

  return (
    <>
      <section className="grid-4" aria-label="Team totals">
        <Kpi label="Positions" value={number(t.positions)} note={`${number(team.areas.length)} workstreams`} small />
        <Kpi label="Days" value={number(t.days)} note={`${number(t.chargedDays)} charged to the client`} small />
        <Kpi
          label="Revenue"
          value={m(t.revenue)}
          note={`Earned ${m(t.earnedRevenue)} · firm ${m(t.firmRevenue)} · unfilled seats ${m(t.unfilledRevenue)}`}
          small
        />
        {team.canSeePay ? (
          <Kpi label="Cost and GP" value={m(t.cost)} note={`GP ${m(t.grossProfit)} (${t.revenue ? pct(t.grossProfit / t.revenue) : '–'}). Uncharged time ${m(t.uncharged ?? 0)}`} small />
        ) : (
          <Kpi label="Team cost" value={m(t.cost)} note="Individual pay is visible to the Program Director and Finance lead" small />
        )}
      </section>

      {!!t.withoutPay && (
        <div className="callout warn" role="status">
          <strong>
            {number(t.withoutPay)} position{t.withoutPay === 1 ? ' has' : 's have'} revenue but no salary or day cost.
          </strong>{' '}
          {t.estimatedCost
            ? `${m(t.estimatedCost)} of team cost is estimated from each charge-out role's client rate at its estimated cost margin. Enter pay to replace the estimate.`
            : 'Their cost is zero until pay is entered.'}
        </div>
      )}

      {(!!t.gapRevenue || !!t.seatsLate || !!t.offPlan) && (
        <div className="callout warn" role="status">
          {!!t.gapRevenue && (
            <>
              <strong>{m(t.gapRevenue)} of planned revenue is lost to empty seats.</strong>{' '}
            </>
          )}
          {!!t.seatsLate && `${number(t.seatsLate)} position${t.seatsLate === 1 ? ' has a seat' : 's have seats'} open past the expected start. `}
          {!!t.offPlan && `${number(t.offPlan)} position${t.offPlan === 1 ? ' has' : 's have'} people working outside the planned headcount, so not billed. `}
          Open a position to see its people.
        </div>
      )}

      {team.canManage && <Settings team={team} />}

      <TeamMaturity team={team} programId={programId} />

      <section className="card" aria-label="Positions">
        <div className="toolbar">
          <div className="form-field" style={{ flex: '0 1 260px' }}>
            <label htmlFor={areaId}>Workstream</label>
            <select id={areaId} value={area} onChange={(e) => void openRow.guard(() => setArea(e.target.value))}>
              <option value="">All</option>
              {team.areas.map((a) => (
                <option key={a.area}>{a.area}</option>
              ))}
            </select>
          </div>
          {team.canManage && (
            <button type="button" className="btn primary small" style={{ alignSelf: 'end' }} onClick={() => void newForm.guard(() => setAdding(!adding))}>
              {adding ? 'Close' : 'New position'}
            </button>
          )}
        </div>
        <UnsavedScope scope={newForm.scope}>{adding && <PositionForm team={team} onDone={() => setAdding(false)} />}</UnsavedScope>
        {!shown.length ? (
          <p className="empty">{team.positions.length ? 'Nothing matches.' : 'No positions yet. Add one, or import a staffing sheet.'}</p>
        ) : (
          <div className="table-wrap">
            <table className="data compact team-table">
              <thead>
                <tr>
                  <th className="pin">Position</th>
                  {team.canSeePeople && <th>Seats today</th>}
                  <th>Engaged</th>
                  <th aria-label="Headcount by month">
                    Headcount
                    {months.length ? (
                      <span className="hint th-sub">
                        {month(months[0]!, true)} – {month(months[months.length - 1]!, true)}
                      </span>
                    ) : null}
                  </th>
                  <th className="num">Revenue</th>
                  {team.canSeePay && <th className="num">Cost</th>}
                  {team.canSeePay && <th className="num">GP</th>}
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => {
                  const a = team.areas.find((x) => x.area === g)!;
                  return (
                    <Fragment key={g}>
                      <tr className="group-row">
                        <th className="pin" scope="rowgroup">
                          {g} <TierChip line={a} /> <span className="hint">{a.positions} {a.positions === 1 ? 'position' : 'positions'}</span>
                        </th>
                        {team.canSeePeople && <td />}
                        <td className="nowrap">{number(a.days)} days</td>
                        <td />
                        <td className="num">{m(a.revenue)}</td>
                        {team.canSeePay && <td className="num">{m(a.cost ?? 0)}</td>}
                        {team.canSeePay && <td className="num">{m(a.grossProfit ?? 0)}</td>}
                      </tr>
                      {shown
                        .filter((p) => p.area === g)
                        .map((p) => {
                          const isOpen = open === p.id;
                          return (
                            <Fragment key={p.id}>
                              <tr className={`clickable${isOpen ? ' open' : ''}`} onClick={() => void openRow.guard(() => setOpen(isOpen ? null : p.id))}>
                                <td className="pin position-cell">
                                  <div className="position-title">
                                    <button type="button" className="link-button" aria-expanded={isOpen} onClick={(e) => (e.stopPropagation(), void openRow.guard(() => setOpen(isOpen ? null : p.id)))}>
                                      {p.title}
                                    </button>
                                    <span className="hint mono nowrap"> {p.code}</span>
                                  </div>
                                  <div className="position-tags">
                                    <span className={`chip ${p.chargedShare <= 0 ? 'risk' : p.chargedShare < 1 || p.unchargedWindows.length ? 'amber' : 'blue'}`}>{chargeRule(p)}</span>
                                    {p.employment === 'Contractor' && <span className="chip">Contractor</span>}
                                    {p.pending && (
                                      <span className="chip amber" title="Added in the open revision: it costs money and earns nothing until the client approves">
                                        New in revision
                                      </span>
                                    )}
                                    {!p.roleInCatalog && (
                                      <span className="chip risk" title="A charge-out role code from before roles were picked from the catalog. It earns nothing until a role is picked.">
                                        {p.roleCode} not in catalog
                                      </span>
                                    )}
                                    {p.check !== 'OK' && (
                                      <span className="chip risk wrap alert" role="status">
                                        <span aria-hidden="true">⚠</span> {p.check}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                {team.canSeePeople && (
                                  <td>
                                    <SeatChip seats={p.seats} late={p.opening?.late} />
                                  </td>
                                )}
                                <td>
                                  <span className="nowrap">{number(p.days, 1)} days</span>
                                  <div className="hint">
                                    {p.firstDay && p.lastDay ? (
                                      <>
                                        <span className="nowrap">{date(p.firstDay)} –</span> <span className="nowrap">{date(p.lastDay)}</span>
                                      </>
                                    ) : (
                                      'No dates'
                                    )}
                                  </div>
                                </td>
                                <td>
                                  <HeadcountStrip p={p} months={months} peak={peak} daysPerWeek={team.settings.daysPerWeek} />
                                </td>
                                <td className="num">
                                  {m(p.revenue)}
                                  {p.unfilledRevenue > 0.5 && p.unfilledRevenue < p.revenue - 0.5 && <div className="hint">{m(p.unfilledRevenue)} unfilled</div>}
                                  {p.unfilledRevenue > 0.5 && p.unfilledRevenue >= p.revenue - 0.5 && <div className="hint">all unfilled</div>}
                                </td>
                                {team.canSeePay && (
                                  <td className="num" title={p.costEstimated ? 'Estimated from the role rate and its estimated cost margin' : undefined}>
                                    {m(p.cost ?? 0)}
                                    {p.costEstimated && <div className="hint risk-ink">estimated</div>}
                                  </td>
                                )}
                                {team.canSeePay && <td className="num">{m(p.revenue - (p.cost ?? 0))}</td>}
                              </tr>
                              {isOpen && (
                                <tr className="detail-row">
                                  <td colSpan={cols}>
                                    <UnsavedScope scope={openRow.scope}>
                                      <PositionDetail team={team} p={p} onClose={() => setOpen(null)} />
                                    </UnsavedScope>
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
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

/** One small bar per month, its height the month's average headcount. */
function HeadcountStrip({ p, months, peak, daysPerWeek }: { p: TeamPosition; months: string[]; peak: number; daysPerWeek: number }) {
  const w = 4;
  const h = 22;
  return (
    <svg width={months.length * (w + 1)} height={h} role="img" aria-label={`Headcount by month for ${p.title}`} className="strip">
      {months.map((k, i) => {
        const mo = p.months[k];
        const hc = averageHeadcount(mo?.days ?? 0, k, daysPerWeek);
        if (!hc) return null;
        const bh = Math.max(2, (hc / peak) * h);
        const charged = mo && mo.days ? mo.chargedDays / mo.days : 0;
        return (
          <rect key={k} x={i * (w + 1)} y={h - bh} width={w} height={bh} rx={1} fill={charged >= 0.999 ? 'var(--blue-700)' : charged > 0 ? 'var(--blue-400)' : 'var(--line)'}>
            <title>{`${month(k)}: ${number(hc, 1)} people, ${number(mo?.days ?? 0, 1)} days${charged < 0.999 ? `, ${pct(charged, 0)} charged` : ''}`}</title>
          </rect>
        );
      })}
    </svg>
  );
}

function Settings({ team }: { team: TeamPlan }) {
  const { programId } = useProgram();
  const refresh = useRefresh();
  const [f, setF] = useState({
    daysPerWeek: String(team.settings.daysPerWeek),
    workingDaysPerYear: String(team.settings.workingDaysPerYear),
    timeToFillWeeks: String(team.settings.timeToFillWeeks),
  });
  const [saved, setSaved] = useState(false);
  const d = parseNum(f.daysPerWeek);
  const y = parseNum(f.workingDaysPerYear);
  const ttf = parseNum(f.timeToFillWeeks);
  const dirty = d !== team.settings.daysPerWeek || y !== team.settings.workingDaysPerYear || ttf !== team.settings.timeToFillWeeks;
  useUnsavedChanges(dirty, { baseline: false });
  const save = useMutation({
    mutationFn: () =>
      api(`/programs/${programId}/team/settings`, {
        method: 'PATCH',
        body: {
          daysPerWeek: d,
          workingDaysPerYear: y,
          timeToFillWeeks: ttf,
          version: team.settings.version,
        },
      }),
    onSuccess: async () => {
      setSaved(true);
      await refresh();
    },
  });
  return (
    <form
      className="card"
      aria-label="Team settings"
      onSubmit={(e) => {
        e.preventDefault();
        if (d && y && ttf !== null) save.mutate();
      }}
    >
      <div className="toolbar">
        <F label="Working days per headcount-week">
          {(id) => <input id={id} inputMode="decimal" value={f.daysPerWeek} onChange={(e) => (setSaved(false), setF({ ...f, daysPerWeek: e.target.value }))} style={{ width: 120 }} />}
        </F>
        <F label="Working days per year" hint="Turns annual pay into a day cost">
          {(id) => <input id={id} inputMode="decimal" value={f.workingDaysPerYear} onChange={(e) => (setSaved(false), setF({ ...f, workingDaysPerYear: e.target.value }))} style={{ width: 120 }} />}
        </F>
        <F label="Time to fill (weeks)" hint="How long a seat stays empty after someone leaves, or once it is late">
          {(id) => <input id={id} inputMode="decimal" value={f.timeToFillWeeks} onChange={(e) => (setSaved(false), setF({ ...f, timeToFillWeeks: e.target.value }))} style={{ width: 120 }} />}
        </F>
        <button type="submit" className="btn small" disabled={!dirty || !d || !y || ttf === null || ttf < 0 || save.isPending} style={{ alignSelf: 'end' }}>
          Save
        </button>
        {saved && !dirty && (
          <span className="hint" style={{ alignSelf: 'center' }}>
            Saved.
          </span>
        )}
        <UnsavedNote dirty={dirty} />
      </div>
      {save.error && <ErrorBox error={save.error} />}
    </form>
  );
}

function PositionDetail({ team, p, onClose }: { team: TeamPlan; p: TeamPosition; onClose: () => void }) {
  const { programId } = useProgram();
  const refresh = useRefresh();
  const [mode, setMode] = useState<'view' | 'edit' | 'remove'>('view');
  const m = (v: number) => money(v, team.currency, { compact: false });
  if (mode === 'edit') return <PositionForm team={team} p={p} onDone={() => setMode('view')} />;
  if (mode === 'remove')
    return (
      <DeleteWithReason
        what={`position ${p.code}`}
        path={`/programs/${programId}/team/positions/${p.id}`}
        version={p.version}
        onDone={async () => {
          onClose();
          await refresh();
        }}
        onCancel={() => setMode('view')}
      />
    );
  const months = Object.keys(p.months).sort();
  const locked = team.areas.find((a) => a.workstreamId === p.workstreamId)?.locked ?? null;
  return (
    <>
    {team.canSeePeople && (
      <PeoplePanel
        p={p}
        access={{ currency: team.currency, asOfDate: team.asOfDate, canStaff: team.canStaff, canManage: team.canManage, canSeePay: team.canSeePay, positions: team.positions }}
      />
    )}
    <div className="item-detail">
      <div>
        <h3 className="mini-head">By month</h3>
        {months.length ? (
          <div className="table-wrap" style={{ maxHeight: 320 }}>
            <table className="data compact">
              <thead>
                <tr>
                  <th>Month</th>
                  <th className="num">Days</th>
                  <th className="num">Charged</th>
                  <th className="num">Revenue</th>
                  {team.canSeePay && <th className="num">Cost</th>}
                </tr>
              </thead>
              <tbody>
                {months.map((k) => {
                  const x = p.months[k]!;
                  return (
                    <tr key={k}>
                      <td>
                        {month(k)} {x.actual && <span className="chip good">Actual</span>}
                      </td>
                      <td className="num">{number(x.days, 1)}</td>
                      <td className="num">{number(x.chargedDays, 1)}</td>
                      <td className="num">{money(x.revenue, team.currency)}</td>
                      {team.canSeePay && <td className="num">{money(x.cost ?? 0, team.currency)}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="hint">No headcount planned yet.</p>
        )}
      </div>
      <div>
        <h3 className="mini-head">Details</h3>
        <dl className="facts">
          <dt>Workstream</dt>
          <dd>{p.area}</dd>
          <dt>Employment</dt>
          <dd>{p.employment}</dd>
          <dt>Charge-out role</dt>
          <dd>
            {!p.roleInCatalog
              ? `${p.roleCode}: not in the catalog, so it earns nothing. Pick a charge-out role.`
              : p.roleCode
                ? `${p.roleCode} at ${m(p.clientRate)} a day (${rateStatusLabel(p.clientStatus)})`
                : 'None'}
          </dd>
          <dt>Charging</dt>
          <dd>
            {chargeRule(p)}
            {p.unchargedWindows.map((w) => (
              <div key={w.from} className="hint">
                Not charged {date(w.from)} – {date(w.to)}
              </div>
            ))}
          </dd>
          <dt>Tier</dt>
          <dd>
            {p.tier} <span className="hint">(the {p.area} team’s; open seats one step less firm)</span>
          </dd>
          {team.canSeePay && (
            <>
              <dt>Budget pay</dt>
              <dd>
                {p.employment === 'Employee' ? `${m(p.annualSalary ?? 0)} a year` : `${m(p.dayCost ?? 0)} a day`}
                <span className="hint"> for open seats, and people until their pay is in</span>
              </dd>
              <dt>Day cost</dt>
              <dd>
                {m(p.loadedDayCost ?? 0)}
                {p.costEstimated ? (
                  <span className="hint"> estimated: {m(p.clientRate)} client rate less {pct(p.estimateMargin ?? 0)} estimated cost margin, until pay is entered</span>
                ) : (
                  p.employment === 'Employee' && <span className="hint"> with benefits ({p.benefitsAssumptionKey || 'none'})</span>
                )}
              </dd>
              <dt>Bonus</dt>
              <dd>{p.bonus ? `${m(p.bonus)} paid ${month(p.paidBonusMonth!)} (${p.bonusAssumptionKey})` : 'None'}</dd>
              {!!p.oneTimeCost && (
                <>
                  <dt>One-time costs</dt>
                  <dd>
                    {m(p.oneTimeCost)}
                    <span className="hint">
                      {' '}
                      for people in seats{p.openSeatHires?.length ? ` and ${number(p.openSeatHires.length)} forecast hire${p.openSeatHires.length === 1 ? '' : 's'}` : ''}. See One-time costs
                    </span>
                  </dd>
                </>
              )}
              {!!p.actualCost && (
                <>
                  <dt>Actuals so far</dt>
                  <dd>{m(p.actualCost)}</dd>
                </>
              )}
            </>
          )}
          {p.note && (
            <>
              <dt>Note</dt>
              <dd>{p.note}</dd>
            </>
          )}
        </dl>
        {team.canManage && (
          <div className="action-bar" style={{ marginTop: 12 }}>
            <button type="button" className="btn small" onClick={() => setMode('edit')}>
              Edit position
            </button>
            <button type="button" className="btn small" onClick={() => setMode('remove')} disabled={!!locked} title={locked ?? undefined}>
              Remove
            </button>
            {locked && <span className="hint">{locked}</span>}
          </div>
        )}
      </div>
    </div>
    </>
  );
}

function PositionForm({ team, p, onDone }: { team: TeamPlan; p?: TeamPosition; onDone: () => void }) {
  const { programId, program } = useProgram();
  const refresh = useRefresh();
  const catalog = useCatalog(programId);
  const assumptions = useQuery({
    queryKey: ['assumptions', programId],
    queryFn: () => api<AssumptionRow[]>(`/programs/${programId}/assumptions`),
  });
  const reference = useReference(programId);
  const firstWeek = Object.keys(team.positions[0]?.weeks ?? {}).sort()[0] ?? mondayOnOrAfter(new Date().toISOString().slice(0, 10));
  const [f, setF] = useState({
    workstreamId: p?.workstreamId ?? '',
    title: p?.title ?? '',
    employment: p?.employment ?? 'Employee',
    roleItemId: p?.roleItemId ?? '',
    annualSalary: p?.annualSalary ? String(p.annualSalary) : '',
    dayCost: p?.dayCost ? String(p.dayCost) : '',
    benefitsAssumptionKey: p?.benefitsAssumptionKey ?? '',
    bonusAssumptionKey: p?.bonusAssumptionKey ?? '',
    bonusMonth: p?.bonusMonth ?? '',
    chargedShare: String(Math.round((p?.chargedShare ?? 1) * 100)),
    note: p?.note ?? '',
  });
  const [windows, setWindows] = useState(p?.unchargedWindows ?? []);
  const [weeks, setWeeks] = useState<Record<string, number>>(p?.weeks ?? {});
  const { dirty } = useUnsavedChanges({ f, windows, weeks });
  const share = parseNum(f.chargedShare);
  const salary = parseNum(f.annualSalary || '0');
  const dayCost = parseNum(f.dayCost || '0');
  const save = useMutation({
    mutationFn: () => {
      const body = {
        workstreamId: f.workstreamId,
        title: f.title.trim(),
        employment: f.employment,
        roleItemId: f.roleItemId || null,
        benefitsAssumptionKey: f.benefitsAssumptionKey,
        bonusAssumptionKey: f.bonusAssumptionKey,
        bonusMonth: f.bonusMonth || null,
        chargedShare: (share ?? 100) / 100,
        unchargedWindows: windows,
        weeks,
        note: f.note.trim(),
        ...(team.canSeePay ? { annualSalary: salary ?? 0, dayCost: dayCost ?? 0 } : {}),
      };
      return p
        ? api(`/programs/${programId}/team/positions/${p.id}`, {
            method: 'PATCH',
            // A locked team takes back what the client approved unchanged; only a change to it is refused.
            body: { ...body, version: p.version },
          })
        : api(`/programs/${programId}/team/positions`, {
            method: 'POST',
            body,
          });
    },
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const valid = f.workstreamId && f.title.trim() && share !== null && share >= 0 && share <= 100 && salary !== null && dayCost !== null;
  const rates = assumptions.data ?? [];
  const roles = chargeRoles(catalog.data, p?.roleItemId);
  const area = team.areas.find((a) => a.workstreamId === (p?.workstreamId ?? f.workstreamId));
  // While its team is approved with no revision open, what the client approved is shown and not changed here.
  const locked = p ? (team.areas.find((a) => a.workstreamId === p.workstreamId)?.locked ?? null) : null;
  const held = p ? !!team.areas.find((a) => a.workstreamId === p.workstreamId)?.held : false;

  return (
    <form
      className="inline-form"
      aria-label={p ? `Edit ${p.code}` : 'New position'}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate();
      }}
    >
      {locked && (
        <div className="callout" role="status">
          {locked} Headcount, charge-out role, charged share and uncharged dates are locked; title, pay and assumptions can still change.
        </div>
      )}
      <div className="form-grid">
        {p && (
          <F label="Code" hint="Given by the app">
            {(id) => <input id={id} value={p.code} readOnly className="mono" />}
          </F>
        )}
        <F label="Position" wide>
          {(id) => <input id={id} value={f.title} onChange={set('title')} required maxLength={200} />}
        </F>
        <F label="Workstream" hint={held ? 'Its team is with the client or approved, so the position stays in it' : area && !p ? `Team at ${area.tier}` : 'From the Workstreams list'}>
          {(id) => (
            <select id={id} value={f.workstreamId} onChange={set('workstreamId')} required disabled={held}>
              <option value="" disabled>
                Choose…
              </option>
              {listChoices(reference.data, 'workstream', p?.workstreamId).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.text}
                </option>
              ))}
            </select>
          )}
        </F>
        <F label="Employment" hint={p && p.people?.length ? 'Fixed while the position has people' : undefined}>
          {(id) => (
            <select id={id} value={f.employment} onChange={set('employment')} disabled={!!p?.people?.length}>
              {EMPLOYMENT_TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          )}
        </F>
        <F label="Charge-out role" wide hint={p && !p.roleInCatalog ? `Was ${p.roleCode}, which is not in the catalog. Pick the role it should be.` : 'A catalog item priced as Labor. Its client rate is the day rate charged'}>
          {(id) => (
            <select id={id} value={f.roleItemId} onChange={set('roleItemId')} disabled={!!locked}>
              <option value="">None</option>
              {roles.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} · {c.description} {c.clientRate ? `(${money(c.clientRate, team.currency, { compact: false })})` : '(no client rate)'}
                  {c.retired ? ' (retired)' : ''}
                </option>
              ))}
            </select>
          )}
        </F>
        <F label="Charged share (%)" hint="0 = not charged">
          {(id) => <input id={id} inputMode="decimal" value={f.chargedShare} onChange={set('chargedShare')} disabled={!!locked} aria-invalid={share === null || share < 0 || share > 100} />}
        </F>
        {team.canSeePay && f.employment === 'Employee' && (
          <F label={`Annual salary (${team.currency})`}>{(id) => <input id={id} inputMode="decimal" value={f.annualSalary} onChange={set('annualSalary')} aria-invalid={salary === null} />}</F>
        )}
        {team.canSeePay && f.employment === 'Contractor' && (
          <F label={`Day cost (${team.currency})`}>{(id) => <input id={id} inputMode="decimal" value={f.dayCost} onChange={set('dayCost')} aria-invalid={dayCost === null} />}</F>
        )}
        {f.employment === 'Employee' && (
          <>
            <F label="Benefits assumption" hint="A share of salary. Offers assumptions whose purpose is Team cost rate">
              {(id) => <AssumptionSelect id={id} rows={rates} use="teamRate" value={f.benefitsAssumptionKey} onChange={(v) => setF({ ...f, benefitsAssumptionKey: v })} />}
            </F>
            <F label="Bonus assumption" hint="A share of salary earned">
              {(id) => <AssumptionSelect id={id} rows={rates} use="teamRate" value={f.bonusAssumptionKey} onChange={(v) => setF({ ...f, bonusAssumptionKey: v })} />}
            </F>
            <F label="Bonus paid in" hint="Blank = month of the last day">
              {(id) => <input id={id} type="month" value={f.bonusMonth} onChange={set('bonusMonth')} />}
            </F>
          </>
        )}
        <F label="Note" wide>
          {(id) => <input id={id} value={f.note} onChange={set('note')} maxLength={1000} />}
        </F>
      </div>
      {!locked && <Windows windows={windows} onChange={setWindows} />}
      {!locked && <WeekEditor weeks={weeks} start={firstWeek} onChange={setWeeks} />}
      {save.error && <ErrorBox error={save.error} />}
      <div className="action-bar" style={{ marginTop: 12 }}>
        <button type="submit" className="btn primary small" disabled={!valid || save.isPending}>
          {save.isPending ? 'Saving…' : p ? 'Save position' : 'Add position'}
        </button>
        <button type="button" className="btn small" onClick={onDone}>
          Cancel
        </button>
        <UnsavedNote dirty={dirty} />
      </div>
    </form>
  );
}

function mondayOnOrAfter(d: string) {
  const t = Date.parse(`${d}T00:00:00Z`);
  const day = new Date(t).getUTCDay();
  return new Date(t + ((8 - day) % 7) * 86_400_000).toISOString().slice(0, 10);
}

function Windows({ windows, onChange }: { windows: { from: string; to: string }[]; onChange: (w: { from: string; to: string }[]) => void }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const ids = { f: useId(), t: useId() };
  return (
    <fieldset className="sub-fieldset">
      <legend>Uncharged dates</legend>
      {windows.length > 0 && (
        <ul className="chip-list" style={{ marginBottom: 8 }}>
          {windows.map((w, i) => (
            <li key={`${w.from}-${i}`} className="chip amber">
              {date(w.from)} – {date(w.to)}
              <button type="button" className="chip-x" aria-label={`Remove ${w.from} to ${w.to}`} onClick={() => onChange(windows.filter((_, j) => j !== i))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="toolbar">
        <div className="form-field">
          <label htmlFor={ids.f}>From</label>
          <input id={ids.f} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="form-field">
          <label htmlFor={ids.t}>To</label>
          <input id={ids.t} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <button
          type="button"
          className="btn small"
          disabled={!from || !to || to < from}
          onClick={() => {
            onChange([...windows, { from, to }].sort((a, b) => a.from.localeCompare(b.from)));
            setFrom('');
            setTo('');
          }}
        >
          Add window
        </button>
      </div>
    </fieldset>
  );
}

/** Weekly headcount: one row per month, one input per week, plus a range fill. */
function WeekEditor({ weeks, start, onChange }: { weeks: Record<string, number>; start: string; onChange: (w: Record<string, number>) => void }) {
  const [range, setRange] = useState({
    from: Object.keys(weeks).sort()[0] ?? start,
    to: '',
    headcount: '1',
  });
  const [extra, setExtra] = useState<string[]>([]);
  // What is typed in each week cell, kept as text while editing so "0." or "." on the way to 0.5 isn't cleared.
  const [typed, setTyped] = useState<Record<string, string>>({});
  const ids = { f: useId(), t: useId(), h: useId() };
  const shown = useMemo(() => [...new Set([...editingWeeks(weeks, start), ...extra])].sort(), [weeks, start, extra]);
  const total = Object.values(weeks).reduce((s, n) => s + n, 0);
  const hc = parseNum(range.headcount);
  return (
    <fieldset className="sub-fieldset">
      <legend>
        Weekly headcount <span className="hint">{number(total, 1)} headcount-weeks</span>
      </legend>
      <div className="toolbar" style={{ marginBottom: 8 }}>
        <div className="form-field">
          <label htmlFor={ids.f}>From week starting</label>
          <input id={ids.f} type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
        </div>
        <div className="form-field">
          <label htmlFor={ids.t}>To week starting</label>
          <input id={ids.t} type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
        </div>
        <div className="form-field">
          <label htmlFor={ids.h}>Headcount</label>
          <input id={ids.h} inputMode="decimal" value={range.headcount} onChange={(e) => setRange({ ...range, headcount: e.target.value })} style={{ width: 90 }} />
        </div>
        <button
          type="button"
          className="btn small"
          disabled={!range.from || !range.to || range.to < range.from || hc === null || hc < 0}
          onClick={() => onChange(fillWeeks(weeks, range.from, range.to, hc ?? 0))}
        >
          Fill weeks
        </button>
      </div>
      <div className="week-grid" role="group" aria-label="Headcount by week">
        {weeksByMonth(shown).map(([mo, ws]) => (
          <div key={mo} className="week-row">
            <span className="week-month">{month(mo, true)}</span>
            {ws.map((w) => (
              <label key={w} className="week-cell">
                <span>{Number(w.slice(8))}</span>
                <input
                  inputMode="decimal"
                  aria-label={`Headcount for week starting ${date(w)}`}
                  value={typed[w] ?? weeks[w] ?? ''}
                  onChange={(e) => {
                    const text = e.target.value;
                    setTyped({ ...typed, [w]: text });
                    const n = parseNum(text);
                    const next = { ...weeks };
                    if (n && n > 0) next[w] = n;
                    else delete next[w];
                    onChange(next);
                  }}
                  onBlur={() => {
                    const { [w]: _, ...rest } = typed;
                    void _;
                    setTyped(rest);
                  }}
                />
              </label>
            ))}
          </div>
        ))}
      </div>
      {shown.length > 0 && (
        <button type="button" className="link-button" style={{ marginTop: 6 }} onClick={() => setExtra([...extra, ...nextWeeks(shown[shown.length - 1]!, 4)])}>
          Show 4 more weeks
        </button>
      )}
    </fieldset>
  );
}

function nextWeeks(last: string, n: number) {
  const t = Date.parse(`${last}T00:00:00Z`);
  return Array.from({ length: n }, (_, i) => new Date(t + (i + 1) * 7 * 86_400_000).toISOString().slice(0, 10));
}

// ---------------------------------------------------------------- actuals

function Actuals() {
  const { programId } = useProgram();
  const refresh = useRefresh();
  const staffing = useQuery({
    queryKey: ['team-staffing', programId],
    queryFn: () => api<TeamStaffing>(`/programs/${programId}/team/staffing`),
  });
  const actuals = useQuery({
    queryKey: ['team-actuals', programId],
    queryFn: () => api<TeamActual[]>(`/programs/${programId}/team/actuals`),
  });
  const [f, setF] = useState({
    positionId: '',
    personId: '',
    month: '',
    days: '',
    cost: '',
    source: '',
  });
  const [removing, setRemoving] = useState<TeamActual | null>(null);
  useUnsavedChanges({ days: f.days, cost: f.cost }, { baseline: { days: '', cost: '' } });
  const ids = { p: useId(), w: useId(), m: useId(), d: useId(), c: useId(), s: useId() };
  const days = parseNum(f.days || '0');
  const cost = parseNum(f.cost);
  const add = useMutation({
    mutationFn: () =>
      api(`/programs/${programId}/team/actuals`, {
        method: 'POST',
        body: {
          positionId: f.positionId,
          personId: f.personId || null,
          month: f.month,
          days,
          cost,
          source: f.source.trim(),
        },
      }),
    onSuccess: async () => {
      setF({ ...f, days: '', cost: '' });
      await refresh();
    },
  });
  if (actuals.error) return <ErrorBox error={actuals.error} />;
  if (staffing.error) return <ErrorBox error={staffing.error} />;
  const team = { currency: staffing.data?.currency ?? 'USD', canManage: staffing.data?.canStaff ?? false, positions: staffing.data?.positions ?? [] };
  const people = team.positions.find((p) => p.id === f.positionId)?.people ?? [];
  const m = (v: number) => money(v, team.currency, { compact: false });
  return (
    <section className="card" aria-label="Team actuals">
      <p className="hint" style={{ marginTop: 0 }}>
        Payroll for a person and month replaces that person's planned cost. A figure for a whole position replaces the position's planned days and cost for the month. Recording the same month
        again replaces it.
      </p>
      {team.canManage && (
        <form
          className="toolbar"
          aria-label="Record an actual"
          onSubmit={(e) => {
            e.preventDefault();
            if (f.positionId && f.month && cost !== null && days !== null) add.mutate();
          }}
        >
          <div className="form-field" style={{ flex: '1 1 260px' }}>
            <label htmlFor={ids.p}>Position</label>
            <select id={ids.p} value={f.positionId} onChange={(e) => setF({ ...f, positionId: e.target.value, personId: '' })}>
              <option value="">Choose…</option>
              {team.positions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} · {p.title}
                </option>
              ))}
            </select>
          </div>
          <div className="form-field" style={{ flex: '1 1 200px' }}>
            <label htmlFor={ids.w}>Person</label>
            <select id={ids.w} value={f.personId} onChange={(e) => setF({ ...f, personId: e.target.value })} disabled={!f.positionId}>
              <option value="">Whole position</option>
              {people.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor={ids.m}>Month</label>
            <input id={ids.m} type="month" value={f.month} onChange={(e) => setF({ ...f, month: e.target.value })} />
          </div>
          <div className="form-field">
            <label htmlFor={ids.d}>Days</label>
            <input id={ids.d} inputMode="decimal" value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })} style={{ width: 90 }} />
          </div>
          <div className="form-field">
            <label htmlFor={ids.c}>Cost ({team.currency})</label>
            <input id={ids.c} inputMode="decimal" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} style={{ width: 130 }} />
          </div>
          <div className="form-field">
            <label htmlFor={ids.s}>Source</label>
            <input id={ids.s} value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} placeholder="e.g. Payroll" maxLength={200} />
          </div>
          <button type="submit" className="btn primary small" disabled={!f.positionId || !f.month || cost === null || days === null || add.isPending}>
            Record
          </button>
        </form>
      )}
      {add.error && <ErrorBox error={add.error} />}
      {!actuals.data ? (
        <p className="hint">Loading…</p>
      ) : !actuals.data.length ? (
        <p className="empty">No actuals recorded yet.</p>
      ) : (
        <div className="table-wrap">
          <table className="data compact">
            <thead>
              <tr>
                <th>Month</th>
                <th>Position</th>
                <th>Person</th>
                <th className="num">Days</th>
                <th className="num">Cost</th>
                <th>Source</th>
                {team.canManage && <th />}
              </tr>
            </thead>
            <tbody>
              {actuals.data.map((a) =>
                removing?.id === a.id ? (
                  <tr key={a.id}>
                    <td colSpan={7}>
                      <DeleteWithReason
                        what={`the ${month(a.month)} actual for ${a.person ?? a.code}`}
                        path={`/programs/${programId}/team/actuals/${a.id}`}
                        version={a.version}
                        onDone={async () => {
                          setRemoving(null);
                          await refresh();
                        }}
                        onCancel={() => setRemoving(null)}
                      />
                    </td>
                  </tr>
                ) : (
                  <tr key={a.id}>
                    <td>{month(a.month)}</td>
                    <td>
                      {a.title} <span className="hint mono">{a.code}</span>
                    </td>
                    <td>{a.person ?? <span className="hint">whole position</span>}</td>
                    <td className="num">{number(a.days, 1)}</td>
                    <td className="num">{m(a.cost)}</td>
                    <td>{a.source}</td>
                    {team.canManage && (
                      <td>
                        <button type="button" className="icon-btn" aria-label={`Remove the ${month(a.month)} actual for ${a.code}`} onClick={() => setRemoving(a)}>
                          ×
                        </button>
                      </td>
                    )}
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ----------------------------------------------------------------- import

interface Pick {
  include: boolean;
  /** The workstream as the sheet names it; matched to the list below the sheet picker. */
  area: string;
  title: string;
  roleItemId: string;
}

/** A sheet workstream picked as a list value's id, or added to the list under its own name. */
const ADD = 'add';
const wsKey = (s: string) => s.trim().toLowerCase();

function ImportSheet({ team, onDone }: { team: TeamPlan; onDone: () => void }) {
  const { programId } = useProgram();
  const refresh = useRefresh();
  const catalog = useCatalog(programId);
  const reference = useReference(programId);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<{
    fileName: string;
    sheets: TeamSheet[];
    workstreams: SheetWorkstream[];
    canAddWorkstreams: boolean;
  } | null>(null);
  const [sheet, setSheet] = useState(0);
  const [picks, setPicks] = useState<Pick[]>([]);
  /** Sheet workstream (by key) → a Workstreams list id, ADD, or '' while unchosen. */
  const [streams, setStreams] = useState<Record<string, string>>({});
  const [defaults, setDefaults] = useState({
    employment: 'Employee',
    tidy: true,
  });
  const ids = { f: useId(), s: useId(), e: useId() };
  const roles = chargeRoles(catalog.data);
  // A sheet that has been read but not turned into positions is work in hand.
  useUnsavedChanges(!!result, { baseline: false });
  const leave = useLeaveWithoutAsking();

  function choose(sheets: TeamSheet[], i: number, tidy = defaults.tidy) {
    const s = sheets[i];
    if (!s) return setPicks([]);
    setPicks(
      s.positions.map((p) => {
        const title = tidy ? tidyCase(p.title) : p.title;
        const code = matchRole(p.title, roles);
        return {
          include: !p.excluded,
          area: p.area,
          title,
          roleItemId: roles.find((c) => c.code === code)?.id ?? '',
        };
      }),
    );
  }

  const read = useMutation({
    mutationFn: () => upload<NonNullable<typeof result>>(`/programs/${programId}/team/import/preview?fileName=${encodeURIComponent(file!.name)}`, file!),
    onSuccess: (r) => {
      setResult(r);
      // Each workstream the sheet names starts at the list value it matches, ignoring capitals.
      setStreams(Object.fromEntries(r.workstreams.map((w) => [wsKey(w.name), w.id ?? ''])));
      const first = Math.max(
        0,
        r.sheets.findIndex((s) => !s.problem),
      );
      setSheet(first);
      choose(r.sheets, first);
    },
  });
  const s = result?.sheets[sheet];
  const chosen = s ? picks.map((p, i) => ({ p, src: s.positions[i]! })).filter((x) => x.p.include) : [];
  const named = [...new Map(chosen.map(({ p }) => [wsKey(p.area), p.area.trim()])).values()].filter(Boolean);
  const unmatched = named.filter((n) => !streams[wsKey(n)]);
  const added = named.filter((n) => streams[wsKey(n)] === ADD);
  const nameFor = (n: string) => (defaults.tidy ? tidyCase(n) : n).trim();
  const create = useMutation({
    mutationFn: () =>
      api<{ created: number }>(`/programs/${programId}/team/positions/bulk`, {
        method: 'POST',
        body: {
          positions: chosen.map(({ p, src }) => ({
            ...(streams[wsKey(p.area)] === ADD ? { workstream: nameFor(p.area) } : { workstreamId: streams[wsKey(p.area)] }),
            title: p.title.trim(),
            roleItemId: p.roleItemId || null,
            employment: defaults.employment,
            weeks: src.weeks,
            note: src.warning ? src.warning : '',
          })),
        },
      }),
    onSuccess: async () => {
      await refresh();
      await leave(onDone);
    },
  });
  const setPick = (i: number, patch: Partial<Pick>) => setPicks(picks.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  return (
    <section className="card" aria-label="Import a staffing sheet">
      <p className="hint" style={{ marginTop: 0 }}>
        Upload a staffing sheet laid out as a weekly grid: one row per position, a workstream column, and one column per week headed by the week's first date. Totals rows are skipped. Pay is not on
        such sheets, so add salaries after importing. New positions get the next codes, and join their workstream’s team at its tier.
      </p>
      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          if (file) read.mutate();
        }}
      >
        <div className="form-field">
          <label htmlFor={ids.f}>File (.xlsx or .csv)</label>
          <input id={ids.f} type="file" accept=".xlsx,.csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </div>
        <button type="submit" className="btn small primary" disabled={!file || read.isPending}>
          {read.isPending ? 'Reading…' : 'Read sheet'}
        </button>
      </form>
      {read.error && <ErrorBox error={read.error} />}
      {result && (
        <>
          <div className="toolbar" style={{ marginTop: 12 }}>
            <div className="form-field" style={{ flex: '1 1 260px' }}>
              <label htmlFor={ids.s}>Sheet</label>
              <select id={ids.s} value={sheet} onChange={(e) => (setSheet(Number(e.target.value)), choose(result.sheets, Number(e.target.value)))}>
                {result.sheets.map((x, i) => (
                  <option key={x.sheet} value={i}>
                    {x.sheet} {x.problem ? `(${x.problem})` : `(${x.positions.length} rows)`}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor={ids.e}>Employment</label>
              <select id={ids.e} value={defaults.employment} onChange={(e) => setDefaults({ ...defaults, employment: e.target.value })}>
                {EMPLOYMENT_TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </div>
            <label className="form-check" style={{ alignSelf: 'end' }}>
              <input type="checkbox" checked={defaults.tidy} onChange={(e) => (setDefaults({ ...defaults, tidy: e.target.checked }), result && choose(result.sheets, sheet, e.target.checked))} /> Tidy
              capitals
            </label>
          </div>
          {s && !s.problem && (
            <p className="hint">
              {s.weekColumns} weeks, {date(s.firstWeek!)} – {date(s.lastWeek!)}. Untick rows to leave out, such as staff who belong on venue lines.
            </p>
          )}
          {s && !s.problem && named.length > 0 && (
            <div className="table-wrap" style={{ marginBottom: 12 }}>
              <table className="data compact" aria-label="Workstreams on the sheet">
                <thead>
                  <tr>
                    <th>Workstream on the sheet</th>
                    <th>In the Workstreams list</th>
                  </tr>
                </thead>
                <tbody>
                  {named.map((n) => {
                    const match = result.workstreams.find((w) => wsKey(w.name) === wsKey(n));
                    return (
                      <tr key={wsKey(n)}>
                        <td>{n}</td>
                        <td>
                          <select value={streams[wsKey(n)] ?? ''} onChange={(e) => setStreams({ ...streams, [wsKey(n)]: e.target.value })} aria-label={`Workstream for ${n}`} aria-invalid={!streams[wsKey(n)]}>
                            <option value="" disabled>
                              {match?.retired ? 'Retired in the list: pick another…' : 'Not in the list: pick one…'}
                            </option>
                            {result.canAddWorkstreams && !match?.id && <option value={ADD}>Add “{nameFor(n)}” to the list</option>}
                            {listChoices(reference.data, 'workstream').map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.text}
                              </option>
                            ))}
                          </select>
                          {!result.canAddWorkstreams && !match?.id && <div className="hint">Only someone who maintains lists can add it.</div>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {s && !s.problem && (
            <div className="table-wrap">
              <table className="data compact" style={{ minWidth: 900 }}>
                <thead>
                  <tr>
                    <th>Add</th>
                    <th>Workstream</th>
                    <th>Position</th>
                    <th className="num">Days</th>
                    <th className="num">Sheet rate</th>
                    <th>Charge-out role</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {s.positions.map((src, i) => {
                    const p = picks[i];
                    if (!p) return null;
                    const role = roles.find((c) => c.id === p.roleItemId);
                    const ws = streams[wsKey(p.area)];
                    const days = src.headcountWeeks * team.settings.daysPerWeek;
                    return (
                      <tr key={src.row} className={p.include ? '' : 'muted-row'}>
                        <td>
                          <input type="checkbox" checked={p.include} onChange={(e) => setPick(i, { include: e.target.checked })} aria-label={`Add ${p.title}`} />
                        </td>
                        <td className="nowrap">
                          {ws === ADD ? `${nameFor(p.area)} (new)` : ws ? (reference.data?.find((r) => r.id === ws)?.value ?? p.area) : <span className="risk-ink">{p.area || 'None'}: pick above</span>}
                        </td>
                        <td>
                          <input value={p.title} onChange={(e) => setPick(i, { title: e.target.value })} aria-label={`Title for row ${src.row}`} style={{ width: 220 }} />
                        </td>
                        <td className="num">{number(days, 1)}</td>
                        <td className="num">
                          {src.sheetRate !== null
                            ? money(src.sheetRate, team.currency, {
                                compact: false,
                              })
                            : ''}
                        </td>
                        <td>
                          <select value={p.roleItemId} onChange={(e) => setPick(i, { roleItemId: e.target.value })} aria-label={`Charge-out role for ${p.title}`} style={{ maxWidth: 220 }}>
                            <option value="">None</option>
                            {roles.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.code} · {c.description}
                              </option>
                            ))}
                          </select>
                          {role && src.sheetRate !== null && Math.abs(role.clientRate - src.sheetRate) > 0.005 && (
                            <div className="hint">
                              Rate card{' '}
                              {money(role.clientRate, team.currency, {
                                compact: false,
                              })}
                            </div>
                          )}
                        </td>
                        <td className="hint">
                          {src.excluded && 'Listed as excluded. '}
                          {src.warning}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {create.error && <ErrorBox error={create.error} />}
          <div className="action-bar" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="btn primary small"
              disabled={!chosen.length || !!unmatched.length || create.isPending || chosen.some(({ p }) => !p.area.trim() || !p.title.trim())}
              onClick={() => create.mutate()}
            >
              {create.isPending ? 'Adding…' : `Add ${chosen.length} ${chosen.length === 1 ? 'position' : 'positions'}`}
            </button>
            {!!unmatched.length && <span className="hint">Pick a workstream for {unmatched.join(', ')} first.</span>}
            {!unmatched.length && !!added.length && <span className="hint">{added.map(nameFor).join(', ')} will be added to the Workstreams list.</span>}
            {chosen.some(({ p }) => !p.area.trim()) && <span className="hint">Some rows have no workstream on the sheet.</span>}
          </div>
        </>
      )}
    </section>
  );
}
