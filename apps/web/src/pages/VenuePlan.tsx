// One venue's plan: where it stands with the client, its totals, a
// venue's details and windows, the plan by day across the windows,
// and the quantities,
// editable while the plan is open. Everything here is at client rates.

import { lineTitle } from '@rolling-forecast/domain';
import { rowGroups } from '../lines-view';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { windowsSpan } from '@rolling-forecast/domain';
import { useMemo, useState } from 'react';
import { api, type PlanRow, type VenuePlan } from '../api';
import { useProgram } from '../components/Shell';
import { VenueDetailsCard, WindowsCard } from '../components/VenueDetails';
import { ErrorBox, Kpi, Skeletons } from '../components/ui';
import { date, money, number, rateStatusLabel } from '../format';
import { FORECAST_KEYS, useVenuePlan } from '../queries';
import { QtyInput, WindowSelect } from '../components/QtyInput';
import { NOT_PLACED, windowText } from '../row-windows';
import { venuePlanRoute } from '../router';
import { planTotals, STATUS_STEPS, statusLabel } from '../venue-plan-view';
import { onSite } from '../day-plan';
import { DayPlanCard } from '../components/DayPlan';


export function VenuePlanPage() {
  const { programId, preview, program } = useProgram();
  const { venueId } = venuePlanRoute.useParams();
  const q = useVenuePlan(programId, venueId, preview);
  const cur = program?.currency ?? 'USD';
  const plan = q.data;
  const crewPeak = useMemo(() => {
    if (!plan) return { crew: 0, day: null as string | null };
    const labor = plan.rows.filter((r) => r.shape === 'labor').map((r) => r.byDay);
    const days = [...new Set(labor.flatMap((d) => Object.keys(d ?? {})))].sort();
    const crew = onSite(labor, days);
    const max = Math.max(0, ...crew);
    return { crew: max, day: max > 0 ? days.at(crew.indexOf(max)) ?? null : null };
  }, [plan]);

  if (q.error) return <ErrorBox error={q.error} />;
  if (!plan) return <Skeletons />;

  const totals = planTotals(plan.rows);
  const span = windowsSpan(plan.windows);
  const back = preview ? { preview: true } : {};

  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <nav aria-label="Breadcrumb" className="breadcrumb">
          <Link to="/p/$programId/venues" params={{ programId }} search={back}>
            Venue plans
          </Link>
          <span aria-hidden="true">/</span>
          <span>{plan.venue.name}</span>
        </nav>
        <span className="chip blue" style={{ alignSelf: 'flex-start' }}>
          {program?.access.venueScoped ? 'Client rates only. Costs and margins are hidden for your role.' : 'Shown at client rates'}
        </span>
        <div className="page-head">
          <h1 style={{ fontSize: 26 }}>
            {plan.venue.name} venue plan{plan.venue.retired && <span className="chip" style={{ marginLeft: 8, verticalAlign: 'middle' }}>Retired</span>}
          </h1>
          <span className="hint">
            {[plan.venue.city, plan.venue.cluster && `${plan.venue.cluster} cluster`, `Plan version ${plan.venue.planVersion}`, span ? `${date(span.start)} to ${date(span.end)}` : null].filter(Boolean).join(' · ')}
          </span>
        </div>
      </div>

      <StatusCard plan={plan} programId={programId} />

      <VenueDetailsCard plan={plan} programId={programId} />

      <section aria-label="Plan totals" className="grid-4">
        <Kpi label="Plan value at client rates" value={money(totals.value, cur)} note={`${plan.lines.length} forecast ${plan.lines.length === 1 ? 'line' : 'lines'}`} />
        <Kpi label="Labor man-days" value={number(totals.manDays)} note="Crew × days, all labor rows" />
        <Kpi label="Peak crew on site" value={number(crewPeak.crew)} note={crewPeak.day ? `On ${date(crewPeak.day)}` : 'No labor planned by day'} />
        <Kpi label="Rows mapped to forecast" value={number(totals.rows)} note="Every row feeds a forecast line" />
      </section>

      <WindowsCard plan={plan} programId={programId} />

      <DayPlanCard plan={plan} programId={programId} />

      <QuantitiesCard plan={plan} programId={programId} cur={cur} />
    </>
  );
}

// ---------------------------------------------------------------- status

function StatusCard({ plan, programId }: { plan: VenuePlan; programId: string }) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const status = plan.venue.planStatus;
  const at = STATUS_STEPS.findIndex((s) => s.status === status);
  const tiers = plan.tiers;

  const step = status === 'draft' ? 'submit' : status === 'submitted' ? 'sign-off' : 'reopen';
  const target = status === 'draft' ? tiers?.submitted : status === 'submitted' ? tiers?.signedOff : null;
  const moving = target ? plan.rows.filter((r) => r.tier !== target && r.tier !== tiers?.signedOff).length : 0;
  const action = { submit: 'Submit to client', 'sign-off': 'Record client sign-off', reopen: 'Start a new plan version' }[step];
  const note = {
    draft: `Saved as you type. Submitting moves these quantities to ${tiers?.submitted ?? 'the next tier'} in the forecast.`,
    submitted: `With the client. Recording their sign-off moves the quantities to ${tiers?.signedOff ?? 'the next tier'}.`,
    signed_off: `Signed off. Quantities are ${tiers?.signedOff ?? 'firm'}; changes now need a new plan version.`,
  }[status];

  const change = useMutation({
    mutationFn: () => api<{ rowsMoved: number }>(`/programs/${programId}/venues/${plan.venue.id}/plan/${step}`, { method: 'POST', body: { version: plan.venue.version } }),
    onSuccess: async () => {
      setConfirming(false);
      await Promise.all(FORECAST_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });

  return (
    <section className="card" aria-label="Plan status">
      <ol className="steps">
        {STATUS_STEPS.map((s, i) => (
          <li key={s.status} className={i < at ? 'done' : i === at ? 'current' : ''} aria-current={i === at ? 'step' : undefined}>
            <span className="step-dot" aria-hidden="true">
              {i < at ? '✓' : i + 1}
            </span>
            <span>
              <strong>{s.label}</strong>
              {tiers && i > 0 && <span className="hint"> · rows become {i === 1 ? tiers.submitted : tiers.signedOff}</span>}
            </span>
          </li>
        ))}
      </ol>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <p className="small" style={{ flex: '1 1 320px' }}>
          {note}
          {plan.venue.planStatusAt && (
            <>
              {' '}
              {statusLabel(status)} on {date(plan.venue.planStatusAt.slice(0, 10))}
              {plan.venue.planStatusByName ? ` by ${plan.venue.planStatusByName}` : ''}.
            </>
          )}
        </p>
        {plan.canChangeStatus &&
          (confirming ? (
            <div className="actions" role="group" aria-label="Confirm">
              <span className="small">{target ? `${moving} ${moving === 1 ? 'row moves' : 'rows move'} to ${target}.` : 'The plan reopens as a draft with its quantities as they are.'}</span>
              <button type="button" className="btn primary small" disabled={change.isPending} onClick={() => change.mutate()}>
                {change.isPending ? 'Saving…' : `Confirm: ${action.toLowerCase()}`}
              </button>
              <button type="button" className="btn small" onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </div>
          ) : (
            <button type="button" className={`btn${step === 'reopen' ? '' : ' primary'}`} onClick={() => setConfirming(true)}>
              {action}
            </button>
          ))}
      </div>
      {change.error ? <ErrorBox error={change.error} /> : null}
      {!tiers && <p className="small">This program has no quantity tiers set up for venue plans, so the status cannot change.</p>}
    </section>
  );
}

// ------------------------------------------------------------ quantities

/** Where a labor row sits: its window with the window's dates, or its phase alone with a note that its days are not set. */
function RowPlace({ row, plan }: { row: PlanRow; plan: VenuePlan }) {
  const w = plan.venue.windows.find((x) => x.id === row.windowId);
  if (w) return <span title={`${date(w.start)} to ${date(w.end)}`}>{windowText(w)}</span>;
  return (
    <>
      {row.phase ? `${row.phase} · ` : ''}
      {row.daily ? 'no window' : <span title="Place this row on one of the venue’s windows, or enter its days in the plan by day.">{NOT_PLACED.toLowerCase()}</span>}
    </>
  );
}

function QuantitiesCard({ plan, programId, cur }: { plan: VenuePlan; programId: string; cur: string }) {
  // Rows in groups by the pricing model of their items: Labor, Rental, Per unit.
  const groups = rowGroups(plan.rows);
  return (
    <section className="card flush" aria-label="Quantities">
      <div className="card-head" style={{ padding: '18px 20px 0' }}>
        <h2>Quantities</h2>
        <span className="hint">{plan.canEdit ? 'Changes save when you leave the field.' : 'Read only.'}</span>
      </div>
      {groups.length === 0 ? (
        <div className="empty">No quantities at this venue yet.</div>
      ) : (
        <div className="table-wrap">
          <table className="data" style={{ minWidth: 820 }}>
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Line</th>
                <th scope="col">Quantity</th>
                <th scope="col">Tier</th>
                <th scope="col" className="r">
                  Client rate
                </th>
                <th scope="col" className="r">
                  Value
                </th>
              </tr>
            </thead>
            {groups.map((g) => (
              <tbody key={g.shape}>
                <tr className="group">
                  <th scope="rowgroup" colSpan={6}>
                    {g.label}
                  </th>
                </tr>
                {g.rows.map((r) => (
                  <QtyRow key={r.id} row={r} plan={plan} programId={programId} cur={cur} />
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </section>
  );
}

function QtyRow({ row, plan, programId, cur }: { row: PlanRow; plan: VenuePlan; programId: string; cur: string }) {
  const line = plan.lines.find((l) => l.id === row.lineId);
  const fields: { key: 'crew' | 'units' | 'days' | 'quantity'; label: string; step: number }[] =
    row.shape === 'labor'
      ? [{ key: 'crew', label: 'crew', step: 1 }, { key: 'days', label: 'days', step: 1 }]
      : row.shape === 'rental'
        ? [{ key: 'units', label: 'units', step: 1 }, { key: 'days', label: 'days', step: 1 }]
        : [{ key: 'quantity', label: row.unit || 'qty', step: 1 }];
  return (
    <tr>
      <td>
        {row.description || row.code}
        <div className="hint">
          {[row.code, row.itemDiscipline].filter(Boolean).join(' · ')}
          {!row.inCatalog ? ' · not in the catalog' : ''}
          {row.shape === 'labor' && !plan.canEdit ? <> · <RowPlace row={row} plan={plan} /></> : ''}
          {row.shape === 'labor' && row.billable === false ? ' · not billable' : ''}
        </div>
        {row.shape === 'labor' && plan.canEdit && <WindowSelect row={row} windows={plan.venue.windows} programId={programId} disabled={false} />}
      </td>
      <td>
        <Link className="row-link" to="/p/$programId/lines/$lineId" params={{ programId, lineId: row.lineId }}>
          {line ? [line.workstream, line.category].filter(Boolean).join(' · ') : row.lineCode}
          {line && <span className="sub">{lineTitle(line)}</span>}
        </Link>
      </td>
      <td>
        {row.daily ? (
          <div>
            <strong>{number(Object.values(row.daily).reduce((s, v) => s + v, 0), 1)}</strong> {row.shape === 'labor' ? 'crew-days' : 'unit-days'}
            <div className="hint">Planned by day{Object.keys(row.daily).length ? `, ${date(Object.keys(row.daily).sort()[0]!)} to ${date(Object.keys(row.daily).sort().at(-1)!)}` : ''}</div>
          </div>
        ) : (
        <div className="qty">
          {fields.map((f, i) => (
            <span key={f.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {i > 0 && <span aria-hidden="true">×</span>}
              <QtyInput row={row} field={f.key} label={f.label} step={f.step} programId={programId} disabled={!plan.canEdit} />
            </span>
          ))}
        </div>
        )}
      </td>
      <td>
        <span className="chip">{row.tier}</span>
      </td>
      <td className="r num">
        {money(row.clientRate, cur)}
        <div className="hint">{rateStatusLabel(row.clientStatus, '')}</div>
      </td>
      <td className="r num">{money(row.revenue, cur)}</td>
    </tr>
  );
}
