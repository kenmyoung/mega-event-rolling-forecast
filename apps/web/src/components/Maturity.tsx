// Where a line is on its path, and the steps that move it: mark the estimate
// ready, submit to the client, record the client's approval, start a revision.
// A line on a venue plan is submitted and approved with the plan instead.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { api, type LineDetail, type LineStep } from '../api';
import { date, money } from '../format';
import { LADDER, ladderIndex, maturityNote, tierChip } from '../maturity-view';
import { FORECAST_KEYS } from '../queries';
import { ErrorBox } from './ui';

export function TierChip({ line }: { line: { tier: string; revision: 'draft' | 'submitted' | null } }) {
  const chip = tierChip(line);
  return <span className={`chip ${chip.tone}`}>{chip.text}</span>;
}

/** What each step does, said before it is confirmed. */
const CONFIRM: Record<LineStep, string> = {
  ready: 'The forecast will count this line’s figure in place of its revenue assumption.',
  unready: 'The forecast will go back to this line’s revenue assumption. Its figure is kept.',
  submit: 'The line goes to the client as it is now.',
  approve: 'The client’s approval is recorded. A change after this is a revision.',
  revise: 'What the client approved stays in the forecast while you change the line, until they approve the change.',
};

export function MaturityCard({ line, programId, currency }: { line: LineDetail; programId: string; currency: string }) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState<LineStep | null>(null);
  const at = ladderIndex(line.tier);
  const invoiced = line.clientInvoiced ?? 0;
  const take = useMutation({
    mutationFn: (step: LineStep) => api(`/programs/${programId}/lines/${line.id}/steps/${step}`, { method: 'POST', body: { version: line.version } }),
    onSuccess: async () => {
      setConfirming(null);
      await Promise.all(FORECAST_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });
  const m = (v: number) => money(v, currency);
  const asking = line.steps.find((s) => s.step === confirming);

  return (
    <section className="card" aria-label="Line maturity">
      <ol className="steps">
        {LADDER.map((tier, i) => {
          const actual = tier === 'Actual';
          const state = actual ? (invoiced > 0 ? 'done' : '') : i < at ? 'done' : i === at ? 'current' : '';
          return (
            <li key={tier} className={state} aria-current={i === at ? 'step' : undefined} style={{ flexBasis: 140 }}>
              <span className="step-dot" aria-hidden="true">
                {state === 'done' && !actual ? '✓' : i + 1}
              </span>
              <span>
                <strong>{tier}</strong>
                {actual && <span className="hint"> · {invoiced > 0 ? `${m(invoiced)} invoiced` : 'nothing invoiced yet'}</span>}
                {i === at && line.revision && <span className="hint"> · {line.revision === 'draft' ? 'revision open' : 'revision with the client'}</span>}
              </span>
            </li>
          );
        })}
      </ol>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <p className="small" style={{ flex: '1 1 320px' }}>
          {maturityNote(line, line.rows.length, m)}
          {line.tierAt && line.tier !== 'Allowance' ? ` ${line.revision ? 'Last step' : line.tier} on ${date(line.tierAt)}.` : ''}
          {line.onPlan && (
            <>
              {' '}
              This line is submitted and approved with{' '}
              <Link to="/p/$programId/venues/$venueId" params={{ programId, venueId: line.venueId }}>
                the {line.venue} venue plan
              </Link>
              .
            </>
          )}
          {line.tier === 'Allowance' && line.readyProblem && (line.model === 'Fixed' ? (line.amount ?? 0) > 0 : line.rows.length > 0) ? ` ${line.readyProblem}` : ''}
        </p>
        {asking ? (
          <div className="actions" role="group" aria-label="Confirm">
            <span className="small">{CONFIRM[asking.step]}</span>
            <button type="button" className="btn primary small" disabled={take.isPending} onClick={() => take.mutate(asking.step)}>
              {take.isPending ? 'Saving…' : `Confirm: ${asking.label.toLowerCase()}`}
            </button>
            <button type="button" className="btn small" onClick={() => setConfirming(null)}>
              Cancel
            </button>
          </div>
        ) : (
          <div className="actions">
            {line.steps.map((s) => (
              <button key={s.step} type="button" className={`btn small${s.step === 'unready' || s.step === 'revise' ? '' : ' primary'}`} onClick={() => setConfirming(s.step)}>
                {s.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {take.error ? <ErrorBox error={take.error} /> : null}
    </section>
  );
}

/** A Fixed line's amount: what is submitted to the client and approved. */
export function AmountCard({ line, programId, currency, canEdit }: { line: LineDetail; programId: string; currency: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const [value, setValue] = useState(line.amount === null ? '' : String(line.amount));
  const amount = value.trim() === '' ? null : Number(value);
  const bad = amount !== null && (!Number.isFinite(amount) || amount < 0);
  const changed = amount !== line.amount;
  const save = useMutation({
    mutationFn: () => api(`/programs/${programId}/lines/${line.id}`, { method: 'PATCH', body: { amount, version: line.version } }),
    onSuccess: () => Promise.all(FORECAST_KEYS.map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  });
  const open = canEdit && !line.locked;
  return (
    <section className="card" aria-label="Amount">
      <div className="card-head">
        <h2>Amount</h2>
        <span className="hint">A fixed line has an amount, not quantity rows</span>
      </div>
      <form
        className="actions"
        style={{ alignItems: 'flex-end' }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!bad && changed) save.mutate();
        }}
      >
        <div className="form-field" style={{ maxWidth: 240 }}>
          <label htmlFor="line-amount">Amount ({currency})</label>
          <input id="line-amount" type="number" min={0} step="any" inputMode="decimal" value={value} disabled={!open} onChange={(e) => setValue(e.target.value)} aria-invalid={bad} />
        </div>
        {open && (
          <button type="submit" className="btn primary small" disabled={save.isPending || bad || !changed}>
            {save.isPending ? 'Saving…' : 'Save amount'}
          </button>
        )}
        <span className="small" style={{ flex: '1 1 280px' }}>
          {line.revision && line.approvedAmount !== null
            ? `The client approved ${money(line.approvedAmount, currency, { compact: false })}, which the forecast counts until they approve this revision.`
            : line.locked
              ? line.locked
              : 'This is what is submitted to the client and approved. Until then the revenue assumption is the allowance. Its cost comes from the margin assumption until purchase orders cover it.'}
        </span>
      </form>
      {save.error ? <ErrorBox error={save.error} /> : null}
    </section>
  );
}
