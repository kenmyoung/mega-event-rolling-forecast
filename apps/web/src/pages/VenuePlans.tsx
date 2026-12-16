// Venue plans: one row per venue the user can see, with its plan status and
// value at client rates.

import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useProgram } from '../components/Shell';
import { ErrorBox, Skeletons } from '../components/ui';
import { date, money } from '../format';
import { useLines, useVenues } from '../queries';
import { statusLabel } from '../venue-plan-view';

export function VenuePlansPage() {
  const { programId, preview, program } = useProgram();
  const venues = useVenues(programId);
  const lines = useLines(programId, preview);
  const cur = program?.currency ?? 'USD';

  const byVenue = new Map<string, { count: number; value: number }>();
  for (const l of (lines.data ?? []).filter((x) => x.model !== 'Expense')) {
    const v = byVenue.get(l.venueId) ?? { count: 0, value: 0 };
    byVenue.set(l.venueId, { count: v.count + 1, value: v.value + l.rateCardRevenue });
  }
  // Retired venues keep their plans; they stay out of the list unless asked for.
  const [showRetired, setShowRetired] = useState(false);
  const own = (venues.data ?? []).filter((v) => !v.isShared);
  const retiredCount = own.filter((v) => v.retired).length;
  const shown = own.filter((v) => showRetired || !v.retired);

  return (
    <>
      <div className="page-head">
        <h1>Venue plans</h1>
        <span className="hint">Quantities per venue at client rates. Submitting a plan and recording the client’s sign-off firm up its quantities in the forecast.</span>
        {retiredCount > 0 && (
          <label className="form-check">
            <input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> Show retired ({retiredCount})
          </label>
        )}
      </div>
      {venues.error ? <ErrorBox error={venues.error} /> : null}
      {!venues.data ? (
        <Skeletons count={1} height={240} />
      ) : (
        <section className="card flush">
          {shown.length === 0 ? (
            <div className="empty">{own.length ? 'Every venue here is retired. Tick Show retired to see them.' : 'No venues are assigned to you yet.'}</div>
          ) : (
            <div className="table-wrap">
              <table className="data" style={{ minWidth: 640 }}>
                <thead>
                  <tr>
                    <th scope="col">Venue</th>
                    <th scope="col">Cluster</th>
                    <th scope="col">Plan</th>
                    <th scope="col" className="r">
                      Lines
                    </th>
                    <th scope="col" className="r">
                      Value at client rates
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((v) => {
                    const t = byVenue.get(v.id);
                    return (
                      <tr key={v.id}>
                        <td>
                          <Link className="row-link" to="/p/$programId/venues/$venueId" params={{ programId, venueId: v.id }} search={preview ? { preview: true } : {}}>
                            {v.name}
                          </Link>
                          {v.retired && <span className="chip"> Retired</span>}
                        </td>
                        <td>{v.cluster || '—'}</td>
                        <td>
                          <span className={`chip${v.planStatus === 'signed_off' ? ' good' : v.planStatus === 'submitted' ? ' blue' : ''}`}>{statusLabel(v.planStatus)}</span>{' '}
                          <span className="hint">
                            v{v.planVersion}
                            {v.planStatusAt ? ` · ${date(v.planStatusAt.slice(0, 10))}` : ''}
                          </span>
                        </td>
                        <td className="r num">{lines.data ? (t?.count ?? 0) : '…'}</td>
                        <td className="r num">{lines.data ? money(t?.value ?? 0, cur) : '…'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </>
  );
}
