// Forecast lines: every line with its EAC, filtered by venue, workstream or
// text. Venue roles see their venues only, at client rates (no cost columns).

import { Link, useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import type { Line } from '../api';
import { PreviewToggle, useProgram } from '../components/Shell';
import { ErrorBox, Skeletons } from '../components/ui';
import { LineForm } from '../components/LineEditing';
import { money, monthRange, pct } from '../format';
import { useCockpit, useLines } from '../queries';
import { linesRoute } from '../router';

const BASIS_CHIP: Record<string, string> = { 'Fixed contract': 'good', 'Rate card': 'blue', 'Budget approved': '', Assumption: 'risk' };

export function LinesPage() {
  const { programId, preview, program, can } = useProgram();
  const search = linesRoute.useSearch();
  const navigate = useNavigate({ from: linesRoute.fullPath });
  const lines = useLines(programId, preview);
  const seesCosts = can('costs.view');
  const cockpit = useCockpit(programId, false, seesCosts);
  const proposals = seesCosts ? (cockpit.data?.proposals.assumptions ?? 0) + (cockpit.data?.proposals.clientRates ?? 0) : 0;
  const cur = program?.currency ?? 'USD';
  const [creating, setCreating] = useState(false);
  const routerNavigate = useNavigate();

  const all = lines.data ?? [];
  const venues = useMemo(() => [...new Map(all.map((l) => [l.venueId, l.venue])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [all]);
  const workstreams = useMemo(() => [...new Set(all.map((l) => l.workstream))].sort(), [all]);
  const q = (search.q ?? '').toLowerCase();
  const shown = all.filter(
    (l) =>
      (!search.venue || l.venueId === search.venue) &&
      (!search.workstream || l.workstream === search.workstream) &&
      (!q || [l.code, l.venue, l.workstream, l.category, l.subcategory, l.owner].some((v) => v.toLowerCase().includes(q))),
  );
  const set = (patch: Partial<typeof search>) => navigate({ search: (s: Record<string, unknown>) => ({ ...s, ...patch }), replace: true, ignoreBlocker: true });
  const sum = (f: (l: Line) => number | undefined) => shown.reduce((s, l) => s + (f(l) ?? 0), 0);
  const totalRev = sum((l) => l.revenueEac);
  const totalCost = sum((l) => l.costEac);
  const venueName = search.venue ? venues.find(([id]) => id === search.venue)?.[1] : undefined;

  return (
    <>
      <header className="page-head">
        <div>
          <nav aria-label="Breadcrumb" className="breadcrumb">
            {seesCosts && (
              <>
                <Link to="/p/$programId/cockpit" params={{ programId }} search={preview ? { preview: true } : {}}>
                  Cockpit
                </Link>
                <span aria-hidden="true">/</span>
              </>
            )}
            <span>Forecast lines</span>
          </nav>
          <h1>{venueName ?? search.workstream ?? 'Forecast lines'}</h1>
        </div>
        <div className="actions">
          {can('lines.manage') && !creating && (
            <button type="button" className="btn primary" onClick={() => setCreating(true)}>
              New line
            </button>
          )}
          {seesCosts && <PreviewToggle proposals={proposals} />}
        </div>
      </header>
      {creating && (
        <LineForm
          programId={programId}
          seesCosts={seesCosts}
          defaults={{ venueId: search.venue ?? '', workstream: search.workstream ?? '' }}
          onCancel={() => setCreating(false)}
          onDone={(id) => routerNavigate({ to: '/p/$programId/lines/$lineId', params: { programId, lineId: id }, search: preview ? { preview: true } : {} })}
        />
      )}

      <div className="filters" role="search">
        <label className="visually-hidden" htmlFor="f-venue">
          Venue
        </label>
        <select id="f-venue" value={search.venue ?? ''} onChange={(e) => set({ venue: e.target.value || undefined })}>
          <option value="">All venues</option>
          {venues.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <label className="visually-hidden" htmlFor="f-ws">
          Workstream
        </label>
        <select id="f-ws" value={search.workstream ?? ''} onChange={(e) => set({ workstream: e.target.value || undefined })}>
          <option value="">All workstreams</option>
          {workstreams.map((w) => (
            <option key={w} value={w}>
              {w}
            </option>
          ))}
        </select>
        <label className="visually-hidden" htmlFor="f-q">
          Search lines
        </label>
        <input id="f-q" type="search" placeholder="Search code, category, owner…" defaultValue={search.q ?? ''} onChange={(e) => set({ q: e.target.value || undefined })} />
        {(search.venue || search.workstream || search.q) && (
          <button type="button" className="btn small" onClick={() => set({ venue: undefined, workstream: undefined, q: undefined })}>
            Clear filters
          </button>
        )}
        <span className="hint" style={{ marginLeft: 'auto' }}>
          {shown.length} of {all.length} lines
        </span>
      </div>

      {lines.error ? <ErrorBox error={lines.error} /> : null}
      {!lines.data ? (
        <Skeletons count={1} height={320} />
      ) : (
        <section className="card flush">
          {shown.length === 0 ? (
            <div className="empty">{all.length ? 'No lines match these filters.' : 'No forecast lines yet.'}</div>
          ) : (
            <div className="table-wrap">
              <table className="data" style={{ minWidth: seesCosts ? 980 : 720 }}>
                <thead>
                  <tr>
                    <th scope="col">Line</th>
                    <th scope="col">Months</th>
                    <th scope="col">Revenue basis</th>
                    <th scope="col" className="r">
                      Revenue EAC
                    </th>
                    <th scope="col" className="r">
                      Downside / upside
                    </th>
                    {seesCosts && (
                      <>
                        <th scope="col" className="r">
                          Cost EAC
                        </th>
                        <th scope="col" className="r">
                          Committed
                        </th>
                        <th scope="col" className="r">
                          GP %
                        </th>
                        <th scope="col">Check</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((l) => (
                    <tr key={l.id}>
                      <td>
                        <Link className="row-link" to="/p/$programId/lines/$lineId" params={{ programId, lineId: l.id }} search={preview ? { preview: true } : {}}>
                          {[l.workstream, l.category, l.subcategory].filter(Boolean).join(' · ')}
                        </Link>
                        <span className="sub">
                          {l.code} · {l.venue}
                          {l.owner ? ` · ${l.owner}` : ''}
                        </span>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>{monthRange(l.startMonth, l.endMonth)}</td>
                      <td>
                        {l.model === 'Expense' ? <span className="chip">Expense, not billed</span> : <span className={`chip ${BASIS_CHIP[l.revenueBasis] ?? ''}`}>{l.revenueBasis}</span>}
                      </td>
                      <td className="r">{l.model === 'Expense' ? <span className="muted">–</span> : money(l.revenueEac, cur)}</td>
                      <td className="r muted">
                        {l.model === 'Expense' ? '–' : `${money(l.downsideRevenue, cur)} / ${money(l.upsideRevenue, cur)}`}
                      </td>
                      {seesCosts && (
                        <>
                          <td className="r">{money(l.costEac ?? 0, cur)}</td>
                          <td className="r">{money(l.committedCost ?? 0, cur)}</td>
                          <td className="r">{l.model === 'Expense' ? <span className="muted">–</span> : pct(l.gpPct ?? 0)}</td>
                          <td>{l.check && l.check !== 'OK' ? <span className="chip risk">{l.check}</span> : <span className="chip good">OK</span>}</td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td>Total ({shown.length})</td>
                    <td />
                    <td />
                    <td className="r">{money(totalRev, cur)}</td>
                    <td className="r muted">
                      {money(sum((l) => l.downsideRevenue), cur)} / {money(sum((l) => l.upsideRevenue), cur)}
                    </td>
                    {seesCosts && (
                      <>
                        <td className="r">{money(totalCost, cur)}</td>
                        <td className="r">{money(sum((l) => l.committedCost), cur)}</td>
                        <td className="r">{pct(totalRev ? (totalRev - totalCost) / totalRev : 0)}</td>
                        <td />
                      </>
                    )}
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </section>
      )}
    </>
  );
}
