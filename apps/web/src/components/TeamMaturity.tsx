// Each workstream's team on the team plan matures as one, with the steps a
// forecast line takes: mark the estimate ready, submit to the client, record
// the client's approval, start a revision. Open seats stay one step less firm
// than their team. While a team is approved with no revision open, what the
// client approved (headcount, charge-out role, charged share) is locked.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { api, type TeamArea, type TeamPlan, type TeamStep } from '../api';
import { money } from '../format';
import { FORECAST_KEYS } from '../queries';
import { TierChip } from './Maturity';
import { ErrorBox } from './ui';

/** What each step does, said before it is confirmed. */
const CONFIRM: Record<TeamStep, string> = {
  ready: 'The forecast will count this team’s positions as an estimate, not an allowance.',
  unready: 'The team goes back to Allowance. Its positions are kept.',
  submit: 'The team’s positions go to the client as they are now.',
  approve: 'The client’s approval is recorded. Headcount, charge-out role and charged share are then locked until a revision.',
  revise: 'What the client approved stays in the forecast while you change the team, until they approve the change.',
};

export function TeamMaturity({ team, programId }: { team: TeamPlan; programId: string }) {
  const m = (v: number) => money(v, team.currency);
  const qc = useQueryClient();
  const [asking, setAsking] = useState<{ area: TeamArea; step: TeamStep; label: string } | null>(null);
  const take = useMutation({
    mutationFn: ({ area, step }: { area: TeamArea; step: TeamStep }) => api(`/programs/${programId}/team/teams/${area.teamId}/steps/${step}`, { method: 'POST', body: { version: area.version } }),
    onSuccess: async () => {
      setAsking(null);
      await Promise.all(['team', 'team-staffing', ...FORECAST_KEYS].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });
  if (!team.areas.length) return null;
  return (
    <section className="card" aria-label="Workstream teams">
      <div className="card-head">
        <h2>Workstream teams</h2>
        <span className="hint">Each workstream’s team goes to the client as one. Open seats stay one step less firm than their team.</span>
      </div>
      <div className="table-wrap">
        <table className="data compact">
          <thead>
            <tr>
              <th>Workstream</th>
              <th>Tier</th>
              <th className="num">Positions</th>
              <th className="num">Revenue</th>
              <th className="num">Client invoiced</th>
              <th>Next step</th>
            </tr>
          </thead>
          <tbody>
            {team.areas.map((a) => {
              const confirming = asking?.area.workstreamId === a.workstreamId ? asking : null;
              return (
                <Fragment key={a.workstreamId}>
                  <tr>
                    <th scope="row">{a.area}</th>
                    <td>
                      <TierChip line={a} />
                      {a.locked && (
                        <div className="hint" title={a.locked}>
                          Locked: start a revision to change it
                        </div>
                      )}
                    </td>
                    <td className="num">{a.positions}</td>
                    <td className="num">{m(a.revenue)}</td>
                    <td className="num">
                      {a.invoiced ? m(a.invoiced) : '–'}
                      {a.invoicedAboveRevenue && (
                        <div className="hint risk-ink" role="status">
                          Above revenue
                        </div>
                      )}
                    </td>
                    <td>
                      {confirming ? (
                        <span className="hint">Confirm below</span>
                      ) : a.steps.length ? (
                        <div className="actions">
                          {a.steps.map((s) => (
                            <button
                              key={s.step}
                              type="button"
                              className={`btn small${s.step === 'unready' || s.step === 'revise' ? '' : ' primary'}`}
                              onClick={() => setAsking({ area: a, step: s.step, label: s.label })}
                              aria-label={`${s.label}: ${a.area}`}
                            >
                              {s.label}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <span className="hint">{a.revision === 'submitted' || a.tier === 'Submitted' ? 'With the client' : '–'}</span>
                      )}
                    </td>
                  </tr>
                  {confirming && (
                    <tr className="detail-row">
                      <td colSpan={6}>
                        <div className="actions" role="group" aria-label="Confirm">
                          <span className="small">
                            <strong>{a.area}:</strong> {CONFIRM[confirming.step]}
                          </span>
                          <button type="button" className="btn primary small" disabled={take.isPending} onClick={() => take.mutate({ area: a, step: confirming.step })}>
                            {take.isPending ? 'Saving…' : `Confirm: ${confirming.label.toLowerCase()}`}
                          </button>
                          <button type="button" className="btn small" onClick={() => setAsking(null)}>
                            Cancel
                          </button>
                        </div>
                        {take.error ? <ErrorBox error={take.error} /> : null}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
