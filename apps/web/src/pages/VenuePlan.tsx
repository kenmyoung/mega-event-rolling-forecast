// One venue's plan: where it stands with the client, its totals, a
// day-by-day crew timeline across the venue's phases, and the quantities,
// editable while the plan is open. Everything here is at client rates.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { api, type PlanRow, type VenuePlan } from '../api';
import { useProgram } from '../components/Shell';
import { ErrorBox, Kpi, Skeletons } from '../components/ui';
import { date, money, number } from '../format';
import { useVenuePlan } from '../queries';
import { venuePlanRoute } from '../router';
import { buildTimeline, planTotals, STATUS_STEPS, statusLabel, type Timeline } from '../venue-plan-view';

const STALE_KEYS = ['venue-plan', 'venues', 'lines', 'line', 'cockpit'];

export function VenuePlanPage() {
  const { programId, preview, program } = useProgram();
  const { venueId } = venuePlanRoute.useParams();
  const q = useVenuePlan(programId, venueId, preview);
  const cur = program?.currency ?? 'USD';
  const plan = q.data;
  const timeline = useMemo(() => (plan ? buildTimeline(plan.rows, plan.windows) : null), [plan]);

  if (q.error) return <ErrorBox error={q.error} />;
  if (!plan || !timeline) return <Skeletons />;

  const totals = planTotals(plan.rows);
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
          <h1 style={{ fontSize: 26 }}>{plan.venue.name} venue plan</h1>
          <span className="hint">
            {[plan.venue.cluster && `${plan.venue.cluster} cluster`, `Plan version ${plan.venue.planVersion}`, plan.windows.length ? `${date(plan.windows[0]!.start)} to ${date(plan.windows.at(-1)!.end)}` : null].filter(Boolean).join(' · ')}
          </span>
        </div>
      </div>

      <StatusCard plan={plan} programId={programId} />

      <section aria-label="Plan totals" className="grid-4">
        <Kpi label="Plan value at client rates" value={money(totals.value, cur)} note={`${plan.lines.length} forecast ${plan.lines.length === 1 ? 'line' : 'lines'}`} />
        <Kpi label="Labor man-days" value={number(totals.manDays)} note="Crew × days, all labor rows" />
        <Kpi label="Peak crew on site" value={number(timeline.peak.crew)} note={timeline.peak.day ? `On ${date(timeline.peak.day)}` : 'No labor scheduled'} />
        <Kpi label="Rows mapped to forecast" value={number(totals.rows)} note="Every row feeds a forecast line" />
      </section>

      <TimelineCard timeline={timeline} windows={plan.windows} />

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
      await Promise.all(STALE_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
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

// -------------------------------------------------------------- timeline

const COL = 18;

function TimelineCard({ timeline, windows }: { timeline: Timeline; windows: VenuePlan['windows'] }) {
  const { days, bars, crew, peak, unscheduled } = timeline;
  if (!windows.length) {
    return (
      <section className="card">
        <h2>Crew on site by day</h2>
        <div className="empty">This venue has no phase dates yet, so its labor cannot be placed on a timeline.</div>
      </section>
    );
  }
  const cols = `var(--tl-label) repeat(${days.length}, ${COL}px)`;
  const max = Math.max(1, peak.crew);
  return (
    <section className="card" aria-label="Crew on site by day">
      <div className="card-head">
        <h2>Crew on site by day</h2>
        <span className="hint">Each labor row starts on the first day of its phase. Sundays are shaded.</span>
      </div>
      <div className="table-wrap">
        <div className="tl" style={{ gridTemplateColumns: cols, minWidth: `calc(var(--tl-label) + ${days.length * COL}px)` }}>
          <span className="tl-label" />
          {windows.map((w, i) => (
            <span key={w.key} className={`tl-phase p${i % 4}`} style={{ gridColumn: `span ${w.days}` }} title={`${w.label}: ${date(w.start)} to ${date(w.end)}`}>
              {w.days * COL >= 60 ? w.label : ''}
            </span>
          ))}
          <span className="tl-label hint">Day</span>
          {days.map((d) => (
            <span key={d.date} className={`tl-day${d.sunday ? ' sun' : ''}`} title={date(d.date)}>
              {Number(d.date.slice(8))}
            </span>
          ))}
          {bars.map((b) => (
            <BarRow key={b.row.id} bar={b} days={days} />
          ))}
          <span className="tl-label">
            <strong>Crew on site</strong>
          </span>
          {crew.map((c, i) => (
            <span key={days[i]!.date} className={`tl-crew${days[i]!.sunday ? ' sun' : ''}`} title={`${date(days[i]!.date)}: ${c} crew`}>
              <span style={{ height: `${(c / max) * 100}%` }} className={c === peak.crew && c > 0 ? 'peak' : ''} />
            </span>
          ))}
        </div>
      </div>
      {unscheduled.length > 0 && (
        <p className="small">
          Not on the timeline (phase has no dates): {unscheduled.map((r) => `${r.description || r.code} (${r.phase || 'no phase'})`).join(', ')}.
        </p>
      )}
    </section>
  );
}

function BarRow({ bar, days }: { bar: Timeline['bars'][number]; days: Timeline['days'] }) {
  const r = bar.row;
  return (
    <>
      <span className="tl-label" title={`${r.lineCode} · ${r.code}`}>
        {r.description || r.code}
        <span className="hint"> · {r.phase}</span>
      </span>
      {bar.start > 0 && <span style={{ gridColumn: `span ${bar.start}` }} />}
      <span className="tl-bar" style={{ gridColumn: `span ${Math.max(1, bar.length)}` }} title={`${r.crew} crew × ${r.days} days`}>
        {bar.length * COL >= 40 ? `${number(r.crew ?? 0, 1)} crew` : ''}
      </span>
      {bar.overflow > 0 && (
        <span className="tl-over" style={{ gridColumn: `span ${Math.max(1, days.length - bar.start - bar.length)}` }}>
          +{bar.overflow} d past phase end
        </span>
      )}
      {bar.overflow === 0 && days.length - bar.start - bar.length > 0 && <span style={{ gridColumn: `span ${days.length - bar.start - bar.length}` }} />}
    </>
  );
}

// ------------------------------------------------------------ quantities

const DISCIPLINE = { labor: 'Labor', equipment: 'Equipment', print: 'Print' } as const;

function QuantitiesCard({ plan, programId, cur }: { plan: VenuePlan; programId: string; cur: string }) {
  const groups = (['labor', 'equipment', 'print'] as const).map((d) => ({ d, rows: plan.rows.filter((r) => r.discipline === d) })).filter((g) => g.rows.length);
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
              <tbody key={g.d}>
                <tr className="group">
                  <th scope="rowgroup" colSpan={6}>
                    {DISCIPLINE[g.d]}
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
    row.discipline === 'labor'
      ? [{ key: 'crew', label: 'crew', step: 1 }, { key: 'days', label: 'days', step: 1 }]
      : row.discipline === 'equipment'
        ? [{ key: 'units', label: 'units', step: 1 }, { key: 'days', label: 'days', step: 1 }]
        : [{ key: 'quantity', label: row.unit || 'qty', step: 1 }];
  return (
    <tr>
      <td>
        {row.description || row.code}
        <div className="hint">
          {row.code}
          {row.phase ? ` · ${row.phase}` : ''}
          {row.discipline === 'labor' && row.billable === false ? ' · not billable' : ''}
        </div>
      </td>
      <td>
        <Link className="row-link" to="/p/$programId/lines/$lineId" params={{ programId, lineId: row.lineId }}>
          {line ? [line.workstream, line.category].filter(Boolean).join(' · ') : row.lineCode}
        </Link>
      </td>
      <td>
        <div className="qty">
          {fields.map((f, i) => (
            <span key={f.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {i > 0 && <span aria-hidden="true">×</span>}
              <QtyInput row={row} field={f.key} label={f.label} step={f.step} programId={programId} disabled={!plan.canEdit} />
            </span>
          ))}
        </div>
      </td>
      <td>
        <span className="chip">{row.tier}</span>
      </td>
      <td className="r num">
        {money(row.clientRate, cur)}
        <div className="hint">{row.clientStatus}</div>
      </td>
      <td className="r num">{money(row.revenue, cur)}</td>
    </tr>
  );
}

function QtyInput({ row, field, label, step, programId, disabled }: { row: PlanRow; field: 'crew' | 'units' | 'days' | 'quantity'; label: string; step: number; programId: string; disabled: boolean }) {
  const qc = useQueryClient();
  const saved = row[field] ?? 0;
  const [draft, setDraft] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (value: number) => api(`/programs/${programId}/lines/${row.lineId}/rows/${row.id}`, { method: 'PATCH', body: { [field]: value, version: row.version } }),
    onSettled: async () => {
      await Promise.all(STALE_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
      setDraft(null);
    },
  });
  const commit = (raw: string) => {
    const v = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(v) || v < 0 || v === saved) return setDraft(null);
    save.mutate(v);
  };
  const bump = (d: number) => {
    const v = Math.max(0, (draft === null ? saved : Number(draft)) + d);
    setDraft(String(v));
    save.mutate(v);
  };
  const id = `${row.id}-${field}`;
  return (
    <span className={`stepper${save.isError ? ' bad' : ''}`} title={save.error instanceof Error ? save.error.message : undefined}>
      {!disabled && (
        <button type="button" aria-label={`Fewer ${label}`} onClick={() => bump(-step)} disabled={save.isPending || saved <= 0}>
          −
        </button>
      )}
      <label className="visually-hidden" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        inputMode="decimal"
        value={draft ?? String(saved)}
        disabled={disabled || save.isPending}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') setDraft(null);
        }}
      />
      {!disabled && (
        <button type="button" aria-label={`More ${label}`} onClick={() => bump(step)} disabled={save.isPending}>
          +
        </button>
      )}
      <span className="hint">{label}</span>
    </span>
  );
}
