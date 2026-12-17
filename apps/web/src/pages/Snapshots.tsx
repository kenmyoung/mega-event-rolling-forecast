// Snapshots: frozen copies of the forecast, taken on demand or at each month
// end, and a comparison of any two (or one against live) with the
// gross-profit bridge by workstream, with expenses and one-time team
// costs as steps of their own.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { api, type CompareLevel, type Snapshot } from '../api';
import { BridgeChart } from '../components/BridgeChart';
import { useProgram } from '../components/Shell';
import { useUnsavedChanges } from '../components/Unsaved';
import { ErrorBox, Kpi, Skeletons } from '../components/ui';
import { date, money, pct } from '../format';
import { useCompare, useSnapshots } from '../queries';
import { snapshotsRoute } from '../router';

const LEVELS: { key: CompareLevel; label: string }[] = [
  { key: 'workstream', label: 'Workstream' },
  { key: 'venue', label: 'Venue' },
  { key: 'line', label: 'Line' },
  { key: 'program', label: 'Program' },
];

const when = (iso: string | null) => (iso ? date(iso.slice(0, 10)) : 'now');

export function SnapshotsPage() {
  const { programId, program, can } = useProgram();
  const search = snapshotsRoute.useSearch();
  const navigate = useNavigate({ from: snapshotsRoute.fullPath });
  const list = useSnapshots(programId);
  const cur = program?.currency ?? 'USD';
  const snaps = list.data ?? [];
  const from = search.from ?? snaps[0]?.id;
  const to = search.to ?? 'live';
  const level = search.level ?? 'workstream';
  const cmp = useCompare(programId, from, to, level);
  const set = (patch: Partial<typeof search>) => navigate({ search: (s: Record<string, unknown>) => ({ ...s, ...patch }), replace: true, ignoreBlocker: true });

  if (list.error) return <ErrorBox error={list.error} />;
  if (!list.data) return <Skeletons />;

  return (
    <>
      <header className="page-head">
        <div>
          <nav aria-label="Breadcrumb" className="breadcrumb">
            <Link to="/p/$programId/cockpit" params={{ programId }}>
              Cockpit
            </Link>
            <span aria-hidden="true">/</span>
            <span>Snapshots</span>
          </nav>
          <h1>Snapshots and gross-profit bridge</h1>
        </div>
        {can('snapshots.take') && <TakeSnapshot programId={programId} onTaken={(s) => set({ from: s.id, to: 'live' })} />}
      </header>

      {snaps.length === 0 ? (
        <section className="card">
          <div className="empty">
            No snapshots yet. One is taken automatically after each month end{can('snapshots.take') ? ', or take one now to start comparing.' : '.'}
          </div>
        </section>
      ) : (
        <>
          <section className="card" aria-label="Compare">
            <div className="filters" style={{ alignItems: 'end' }}>
              <label className="form-field">
                <span>From</span>
                <select value={from} onChange={(e) => set({ from: e.target.value })}>
                  {snaps.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label} · {when(s.takenAt)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="form-field">
                <span>To</span>
                <select value={to} onChange={(e) => set({ to: e.target.value === 'live' ? undefined : e.target.value })}>
                  <option value="live">Live forecast</option>
                  {snaps.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label} · {when(s.takenAt)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {from === to ? (
              <p className="small">Choose two different forecasts.</p>
            ) : cmp.error ? (
              <ErrorBox error={cmp.error} />
            ) : !cmp.data ? (
              <Skeletons count={1} height={220} />
            ) : (
              <>
                <div className="grid-4">
                  <Kpi label={`GP EAC at ${cmp.data.from.label}`} value={money(cmp.data.bridge.priorGrossProfit, cur)} note={when(cmp.data.from.takenAt)} />
                  <Kpi label={`GP EAC ${to === 'live' ? 'now' : `at ${cmp.data.to.label}`}`} value={money(cmp.data.bridge.currentGrossProfit, cur)} note={to === 'live' ? 'Live forecast' : when(cmp.data.to.takenAt)} />
                  <Kpi label="Movement" value={money(cmp.data.bridge.currentGrossProfit - cmp.data.bridge.priorGrossProfit, cur, { sign: true })} note="Sum of the steps below" delta />
                  <Kpi
                    label="Revenue movement"
                    value={money(Object.values(cmp.data.bridge.steps).reduce((s, x) => s + x.revenue, 0), cur, { sign: true })}
                    note={`Cost ${money(-Object.values(cmp.data.bridge.steps).reduce((s, x) => s + x.cost, 0), cur, { sign: true })}`}
                    small
                  />
                </div>
                <div className="card-head">
                  <h2>Gross-profit bridge by workstream</h2>
                  <span className="hint" style={{ marginLeft: 12 }}>
                  Expense lines and the team's one-time costs have steps of their own.{' '}
                  {cmp.data.matchedBy === 'name' ? 'One side is a snapshot from before links were kept, so workstreams and venues are matched by name.' : 'Workstreams and venues are matched by link and shown by their names today.'}
                </span>
                </div>
                <BridgeChart bridge={cmp.data.bridge} from={cmp.data.from.label} to={to === 'live' ? 'Now' : cmp.data.to.label} currency={cur} />
              </>
            )}
          </section>

          {cmp.data && from !== to && (
            <section className="card flush" aria-label="Differences">
              <div className="card-head" style={{ padding: '18px 20px 0' }}>
                <h2>What moved</h2>
                <div role="tablist" aria-label="Level" className="tabs" style={{ minWidth: 340 }}>
                  {LEVELS.map((l) => (
                    <button key={l.key} type="button" role="tab" aria-selected={level === l.key} onClick={() => set({ level: l.key === 'workstream' ? undefined : l.key })}>
                      {l.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="table-wrap">
                <table className="data" style={{ minWidth: 760 }}>
                  <thead>
                    <tr>
                      <th scope="col">{LEVELS.find((l) => l.key === level)?.label}</th>
                      <th scope="col" className="r">
                        GP before
                      </th>
                      <th scope="col" className="r">
                        GP after
                      </th>
                      <th scope="col" className="r">
                        Revenue change
                      </th>
                      <th scope="col" className="r">
                        Cost change
                      </th>
                      <th scope="col" className="r">
                        GP change
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {cmp.data.rows.map((r) => (
                      <tr key={r.key}>
                        <td>
                          {r.key}
                          {r.name && <span className="sub"> {r.name}</span>}
                          {r.status !== 'both' && <span className={`chip${r.status === 'added' ? ' blue' : ' risk'}`} style={{ marginLeft: 8 }}>{r.status === 'added' ? 'New' : 'Removed'}</span>}
                        </td>
                        <td className="r num">{money(r.from.gp, cur)}</td>
                        <td className="r num">{money(r.to.gp, cur)}</td>
                        <td className="r num">{money(r.delta.revenue, cur, { sign: true })}</td>
                        <td className="r num">{money(r.delta.cost, cur, { sign: true })}</td>
                        <td className="r num" style={{ fontWeight: 600, color: r.delta.gp < -0.5 ? 'var(--risk-ink)' : undefined }}>
                          {money(r.delta.gp, cur, { sign: true })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <History snaps={snaps} cur={cur} />
        </>
      )}
    </>
  );
}

function TakeSnapshot({ programId, onTaken }: { programId: string; onTaken: (s: Snapshot) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  useUnsavedChanges(label.trim(), { baseline: '', enabled: open });
  const take = useMutation({
    mutationFn: () => api<Snapshot>(`/programs/${programId}/snapshots`, { method: 'POST', body: { label } }),
    onSuccess: async (s) => {
      setOpen(false);
      setLabel('');
      await qc.invalidateQueries({ queryKey: ['snapshots'] });
      await qc.invalidateQueries({ queryKey: ['cockpit'] });
      onTaken(s);
    },
  });
  if (!open)
    return (
      <div className="actions">
        <button type="button" className="btn primary" onClick={() => setOpen(true)}>
          Take snapshot
        </button>
      </div>
    );
  return (
    <form
      className="actions"
      onSubmit={(e) => {
        e.preventDefault();
        take.mutate();
      }}
    >
      <label className="visually-hidden" htmlFor="snap-label">
        Snapshot name
      </label>
      <input id="snap-label" className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name, e.g. Before board review" maxLength={120} required autoFocus />
      <button type="submit" className="btn primary" disabled={take.isPending || !label.trim()}>
        {take.isPending ? 'Saving…' : 'Save snapshot'}
      </button>
      <button type="button" className="btn" onClick={() => setOpen(false)}>
        Cancel
      </button>
      {take.error ? <ErrorBox error={take.error} /> : null}
    </form>
  );
}

function History({ snaps, cur }: { snaps: Snapshot[]; cur: string }) {
  return (
    <section className="card flush" aria-label="All snapshots">
      <div className="card-head" style={{ padding: '18px 20px 0' }}>
        <h2>All snapshots</h2>
        <span className="hint">Snapshots cannot be changed or deleted.</span>
      </div>
      <div className="table-wrap">
        <table className="data" style={{ minWidth: 720 }}>
          <thead>
            <tr>
              <th scope="col">Snapshot</th>
              <th scope="col">Taken</th>
              <th scope="col" className="r">
                Revenue EAC
              </th>
              <th scope="col" className="r">
                Cost EAC
              </th>
              <th scope="col" className="r">
                GP EAC
              </th>
              <th scope="col" className="r">
                GP %
              </th>
            </tr>
          </thead>
          <tbody>
            {snaps.map((s) => (
              <tr key={s.id}>
                <td>
                  {s.label}
                  {s.kind === 'month_end' && (
                    <span className="chip" style={{ marginLeft: 8 }}>
                      Month end
                    </span>
                  )}
                </td>
                <td>
                  {when(s.takenAt)}
                  <span className="sub"> {s.takenByName ?? 'Automatic'}</span>
                </td>
                <td className="r num">{money(s.revenueEac, cur)}</td>
                <td className="r num">{money(s.costEac, cur)}</td>
                <td className="r num">{money(s.grossProfit, cur)}</td>
                <td className="r num">{s.revenueEac ? pct(s.grossProfit / s.revenueEac) : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
